/**
 * "Route links around systems" (prototype). Orthogonal link paths that go
 * around the systems in their way, worked out by libavoid (libavoid-js: the
 * Adaptagrams connector router compiled to WebAssembly, LGPL). The library is
 * only downloaded when the option is on.
 *
 * Routes are worked out for the whole map at once, after a change settles,
 * never per drag frame: while a system is being dragged its links draw the
 * normal way and are routed again when it's dropped. Each route remembers the
 * ends it was routed for, and a link whose ends have since moved falls back to
 * its normal path until the next routing pass.
 */
import { useSyncExternalStore } from 'react';

/** The option (off by default). */
export const ROUTE_LINKS_KEY = 'nexum.map.routeLinks';

export interface RoutePoint { x: number; y: number }
export interface RouteBox {
  id: string; x: number; y: number; w: number; h: number;
  /** Overlaps another system: its links keep to named sides (libavoid can't
   *  choose a side on overlapping shapes). Otherwise the router picks. */
  overlapping?: boolean;
}
export type Side = 'top' | 'right' | 'bottom' | 'left';
export interface RouteLink {
  id: string; source: string; target: string; sourceSide: Side; targetSide: Side;
  /** The side to route from instead, when the handle's side is covered by
   *  another system (overlapping systems). */
  sourceRouteSide?: Side; targetRouteSide?: Side;
  /** The end is locked to its side (the link, or the system's side): the
   *  router must use it rather than pick one. */
  sourceHeld?: boolean; targetHeld?: boolean;
}
/** A routed path, where the link's handles were when it was routed, and the
 *  sides the path really leaves from and arrives on. */
export interface LinkRoute {
  pts: RoutePoint[]; sx: number; sy: number; tx: number; ty: number;
  sourceSide: Side; targetSide: Side;
  /** Where its label goes, clear of the other links' labels if it can be. */
  label: RoutePoint;
}

// ── Store of routed paths ───────────────────────────────────────────────────
let routes = new Map<string, LinkRoute>();
const subs = new Set<() => void>();
function publish(next: Map<string, LinkRoute>): void {
  routes = next;
  subs.forEach((f) => f());
}
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };

/** The routed path for a link, or undefined to draw it the normal way. */
export function useLinkRoute(id: string): LinkRoute | undefined {
  return useSyncExternalStore(subscribe, () => routes.get(id), () => undefined);
}

/** The sides a routed link is drawn on, or undefined when it isn't routed. */
export function routedSides(id: string): { source: Side; target: Side } | undefined {
  const r = routes.get(id);
  return r && { source: r.sourceSide, target: r.targetSide };
}

export function clearLinkRoutes(): void {
  if (routes.size) publish(new Map());
}

// ── libavoid ────────────────────────────────────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Avoid = any;
let avoidPromise: Promise<Avoid> | null = null;

function loadAvoid(): Promise<Avoid> {
  avoidPromise ??= (async () => {
    const { AvoidLib } = await import('libavoid-js');
    // The package doesn't export its .wasm, so it's referenced by path; Vite
    // copies it into the build as an asset.
    await AvoidLib.load(new URL('../../node_modules/libavoid-js/dist/libavoid.wasm', import.meta.url).href);
    return AvoidLib.getInstance();
  })();
  // A failed load can be tried again later.
  avoidPromise.catch(() => { avoidPromise = null; });
  return avoidPromise;
}

const PIN: Record<Side, { x: number; y: number; class: number }> = {
  top:    { x: 0.5, y: 0,   class: 1 },
  right:  { x: 1,   y: 0.5, class: 2 },
  bottom: { x: 0.5, y: 1,   class: 3 },
  left:   { x: 0,   y: 0.5, class: 4 },
};
/** One class on every side's pin: the router picks the side. The handles
 *  were chosen for a curve, and a right-angled path often wants another
 *  (top to west, say). A pin can only have one class -- two at the same spot
 *  stop libavoid routing at all -- so a system has either these or the
 *  per-side ones. */
const ANY_SIDE = 5;
/** How far a held side's pin sits from the any-side one, in pixels, because
 *  of that: far enough for libavoid, too little to see. */
const HELD_PIN_OFFSET = 0.5;

/** The middle of a box's side: where that side's handle is. */
export function sidePoint(b: RouteBox, side: Side): RoutePoint {
  return { x: b.x + PIN[side].x * b.w, y: b.y + PIN[side].y * b.h };
}

/** The side of a box a point on its edge is on. */
export function sideAt(b: RouteBox, p: RoutePoint): Side {
  const gaps: Array<[Side, number]> = [
    ['top', Math.abs(p.y - b.y)], ['right', Math.abs(p.x - b.x - b.w)],
    ['bottom', Math.abs(p.y - b.y - b.h)], ['left', Math.abs(p.x - b.x)],
  ];
  return gaps.reduce((best, g) => (g[1] < best[1] ? g : best))[0];
}

/** Route every link around the boxes and publish the paths. */
export async function routeLinks(boxes: RouteBox[], links: RouteLink[]): Promise<void> {
  const Avoid = await loadAvoid();
  const dir: Record<Side, number> = {
    top: Avoid.ConnDirUp, right: Avoid.ConnDirRight, bottom: Avoid.ConnDirDown, left: Avoid.ConnDirLeft,
  };

  const router = new Avoid.Router(Avoid.OrthogonalRouting);
  // Room kept around each system, and between links running side by side.
  router.setRoutingParameter(Avoid.shapeBufferDistance, 12);
  router.setRoutingParameter(Avoid.idealNudgingDistance, 10);
  router.setRoutingParameter(Avoid.segmentPenalty, 10);
  router.setRoutingOption(Avoid.nudgeOrthogonalSegmentsConnectedToShapes, true);
  router.setRoutingOption(Avoid.nudgeSharedPathsWithCommonEndPoint, true);

  // The sides some link is held to, by system: only those get a pin of their own.
  const heldSides = new Map<string, Set<Side>>();
  const hold = (id: string, side: Side) => {
    const set = heldSides.get(id);
    if (set) set.add(side); else heldSides.set(id, new Set([side]));
  };
  for (const l of links) {
    if (l.sourceHeld) hold(l.source, l.sourceSide);
    if (l.targetHeld) hold(l.target, l.targetSide);
  }

  const shapes = new Map<string, unknown>();
  const boxById = new Map(boxes.map((b) => [b.id, b]));
  for (const b of boxes) {
    const shape = new Avoid.ShapeRef(router, new Avoid.Rectangle(
      new Avoid.Point(b.x, b.y), new Avoid.Point(b.x + b.w, b.y + b.h)));
    // A pin in the middle of each side, leaving that way only (as the handles do).
    for (const side of Object.keys(PIN) as Side[]) {
      const p = PIN[side];
      const pin = new Avoid.ShapeConnectionPin(shape, b.overlapping ? p.class : ANY_SIDE, p.x, p.y, true, 0, dir[side]);
      // Pins are exclusive by default (one link each); a side often has several.
      pin.setExclusive(false);
    }
    if (!b.overlapping) {
      for (const side of heldSides.get(b.id) ?? []) {
        const p = PIN[side];
        const upright = side === 'left' || side === 'right';
        const pin = new Avoid.ShapeConnectionPin(shape, p.class,
          p.x + (upright ? 0 : HELD_PIN_OFFSET / b.w), p.y + (upright ? HELD_PIN_OFFSET / b.h : 0), true, 0, dir[side]);
        pin.setExclusive(false);
      }
    }
    shapes.set(b.id, shape);
  }

  const pinClass = (b: RouteBox, side: Side, routeSide: Side | undefined, held: boolean | undefined): number =>
    b.overlapping ? PIN[routeSide ?? side].class : held ? PIN[side].class : ANY_SIDE;

  const conns: Array<{ id: string; ref: Avoid; s: RoutePoint; t: RoutePoint; sb: RouteBox; tb: RouteBox }> = [];
  for (const l of links) {
    const s = shapes.get(l.source), t = shapes.get(l.target);
    if (!s || !t || l.source === l.target) continue;
    const sb = boxById.get(l.source)!, tb = boxById.get(l.target)!;
    const ref = new Avoid.ConnRef(router,
      new Avoid.ConnEnd(s, pinClass(sb, l.sourceSide, l.sourceRouteSide, l.sourceHeld)),
      new Avoid.ConnEnd(t, pinClass(tb, l.targetSide, l.targetRouteSide, l.targetHeld)));
    conns.push({
      id: l.id, ref, sb, tb, s: sidePoint(sb, l.sourceSide), t: sidePoint(tb, l.targetSide),
    });
  }

  router.processTransaction();
  const next = new Map<string, Omit<LinkRoute, 'label'>>();
  for (const { id, ref, s, t, sb, tb } of conns) {
    const line = ref.displayRoute();
    const pts: RoutePoint[] = [];
    for (let i = 0; i < line.size(); i++) {
      const p = line.get_ps(i);
      pts.push({ x: p.x, y: p.y });
    }
    // A route it couldn't find comes back as a straight line between the
    // systems' centres. Only right-angled paths are routes; anything else
    // draws the normal way.
    const square = pts.every((p, i) => i === 0 || Math.abs(p.x - pts[i - 1].x) < 0.5 || Math.abs(p.y - pts[i - 1].y) < 0.5);
    if (pts.length >= 2 && square) {
      next.set(id, {
        pts, sx: s.x, sy: s.y, tx: t.x, ty: t.y,
        sourceSide: sideAt(sb, pts[0]), targetSide: sideAt(tb, pts[pts.length - 1]),
      });
    }
  }
  Avoid.destroy(router);
  lastBoxes = boxes;
  for (const id of labelSizes.keys()) if (!next.has(id)) labelSizes.delete(id);
  const labels = placeLabels([...next.values()].map((r) => r.pts), boxes, [...next.keys()].map(labelSize));
  publish(new Map([...next].map(([id, r], i) => [id, { ...r, label: labels[i] }])));
}

// ── Drawing a route ─────────────────────────────────────────────────────────
const CORNER = 8;

/** Whether a route still fits: the link's handles are where they were when
 *  it was routed (within a few pixels). The route's own ends can differ --
 *  nudged apart, or on another side when the handle was covered. */
export function routeFits(r: LinkRoute, sx: number, sy: number, tx: number, ty: number): boolean {
  const near = (ax: number, ay: number, x: number, y: number) => Math.abs(ax - x) <= 12 && Math.abs(ay - y) <= 12;
  return near(r.sx, r.sy, sx, sy) && near(r.tx, r.ty, tx, ty);
}

export interface LabelSize { w: number; h: number }
/** Room a link's stack of labels takes, about: for one not measured yet. */
const LABEL: LabelSize = { w: 64, h: 100 };
/** How far apart the spots tried along a run are, and the most per run. */
const SPOT_STEP = 16, MAX_SPOTS = 25;
/** Covering another label is worse than covering the edge of a system. */
const LABEL_COST = 3;

interface Spot extends RoutePoint { onBoxes: number }

/** How much two centred rectangles cover each other. */
function shared(a: RoutePoint, as: LabelSize, b: RoutePoint, bs: LabelSize): number {
  if (!as.w || !bs.w) return 0;
  const w = (as.w + bs.w) / 2 - Math.abs(a.x - b.x), h = (as.h + bs.h) / 2 - Math.abs(a.y - b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Spots along a route for its label, best first: out from the middle of the
 *  longest straight run, then along the shorter ones. */
function spotsAlong(pts: RoutePoint[], size: LabelSize, boxes: RouteBox[]): Spot[] {
  const score = boxScorer(pts, size, boxes);
  const runs = pts.slice(1)
    .map((b, i) => ({ a: pts[i], b, len: Math.hypot(b.x - pts[i].x, b.y - pts[i].y) }))
    .sort((r, s) => s.len - r.len);
  return runs.flatMap(({ a, b, len }) => {
    const side = Math.min((MAX_SPOTS - 1) / 2, Math.floor((len * 0.45) / SPOT_STEP));
    const step = side ? (len * 0.45) / side / len : 0;
    const at = [0.5];
    for (let i = 1; i <= side; i++) at.push(0.5 - i * step, 0.5 + i * step);
    return at.map((f) => {
      return score({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
    });
  });
}

/** Scores a spot by how much of the systems a label there would cover. */
function boxScorer(pts: RoutePoint[], size: LabelSize, boxes: RouteBox[]): (p: RoutePoint) => Spot {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const x0 = Math.min(...xs) - size.w, x1 = Math.max(...xs) + size.w;
  const y0 = Math.min(...ys) - size.h, y1 = Math.max(...ys) + size.h;
  const near = boxes.filter((b) => b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0);
  return (p) => ({ ...p, onBoxes: near.reduce((sum, n) =>
    sum + shared(p, size, { x: n.x + n.w / 2, y: n.y + n.h / 2 }, n), 0) });
}

/** Points along an SVG path of M, L, Q and C commands: every kind of link. */
export function samplePath(d: string): RoutePoint[] {
  const out: RoutePoint[] = [];
  for (const [, cmd, args] of d.matchAll(/([MLQC])([^MLQC]*)/g)) {
    const n = (args.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
    const ctrl = n.flatMap((x, i) => (i % 2 ? [] : [{ x, y: n[i + 1] }]));
    if (cmd === 'M' || cmd === 'L') { out.push(...ctrl); continue; }
    const from = out[out.length - 1];
    const steps = cmd === 'C' ? 24 : 12;
    for (let i = 1; i <= steps; i++) {
      // De Casteljau: works for either curve.
      let ps = [from, ...ctrl];
      while (ps.length > 1) {
        ps = ps.slice(1).map((b, j) => ({ x: ps[j].x + (b.x - ps[j].x) * (i / steps), y: ps[j].y + (b.y - ps[j].y) * (i / steps) }));
      }
      out.push(ps[0]);
    }
  }
  return out;
}

/** Spots along a drawn link, best first: where its label sits by default, then
 *  out from the middle both ways. */
function spotsOnPath(d: string, base: RoutePoint, size: LabelSize, boxes: RouteBox[]): Spot[] {
  const pts = samplePath(d);
  const score = boxScorer([...pts, base], size, boxes);
  const at = [0];
  for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const len = at[at.length - 1];
  const along = (dist: number): RoutePoint => {
    const i = Math.max(1, at.findIndex((v) => v >= dist));
    const f = (dist - at[i - 1]) / (at[i] - at[i - 1] || 1);
    return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f };
  };
  const side = Math.min((MAX_SPOTS - 1) / 2, Math.floor((len * 0.45) / SPOT_STEP));
  const out = [score(base)];
  for (let i = 1; i <= side; i++) {
    const off = (i * len * 0.45) / side;
    out.push(score(along(len / 2 - off)), score(along(len / 2 + off)));
  }
  return out;
}

/** placeLabels, for links drawn the normal way ("Route links" off). */
export function placeOnPaths(
  links: Array<{ path: string; x: number; y: number }>, boxes: RouteBox[], sizes: Array<LabelSize | null | undefined> = [],
): RoutePoint[] {
  const size = links.map((_, i) => (sizes[i] === undefined ? LABEL : sizes[i] ?? { w: 0, h: 0 }));
  return chooseSpots(links.map((l, i) => spotsOnPath(l.path, l, size[i], boxes)), size);
}

/** A spot for each route's label: the first clear one along it, starting from
 *  the middle of its longest straight run. Links with the least room choose
 *  first, so one with plenty doesn't take the only spot another has. Where
 *  nothing is clear, the spot that covers the least. `sizes` are the labels'
 *  own (null: an empty label, in nobody's way). */
export function placeLabels(
  routes: RoutePoint[][], boxes: RouteBox[], sizes: Array<LabelSize | null | undefined> = [],
): RoutePoint[] {
  const size = routes.map((_, i) => (sizes[i] === undefined ? LABEL : sizes[i] ?? { w: 0, h: 0 }));
  return chooseSpots(routes.map((pts, i) => spotsAlong(pts, size[i], boxes)), size);
}

function chooseSpots(spots: Spot[][], size: LabelSize[]): RoutePoint[] {
  const placed: Array<RoutePoint | null> = spots.map(() => null);
  const onLabels = (i: number, p: RoutePoint) =>
    placed.reduce((sum, q, j) => (q && j !== i ? sum + shared(p, size[i], q, size[j]) : sum), 0);
  const choose = (i: number): number => {
    let best: RoutePoint = spots[i][0], least = Infinity;
    for (const s of spots[i]) {
      if (s.onBoxes >= least) continue;
      const cost = s.onBoxes + LABEL_COST * onLabels(i, s);
      if (cost < least) { best = s; least = cost; }
      if (!cost) break;
    }
    placed[i] = { x: best.x, y: best.y };
    return least;
  };
  const room = spots.map((list) => list.filter((s) => !s.onBoxes).length);
  const order = spots.map((_, i) => i).sort((a, b) => room[a] - room[b] || a - b);
  for (const i of order) choose(i);
  // Where two still touch, let each look again now the rest are down.
  for (let pass = 0; pass < 3; pass++) {
    const touching = order.filter((i) => onLabels(i, placed[i]!) > 0);
    if (!touching.length) break;
    for (const i of touching) choose(i);
  }
  return placed as RoutePoint[];
}

// ── Label sizes ─────────────────────────────────────────────────────────────
// Each drawn label reports its size (ConnectionEdge), and the labels are
// placed again when one changes: no need to route the links again for that.
const labelSizes = new Map<string, LabelSize | null>();
let lastBoxes: RouteBox[] = [];
let replaceTimer: ReturnType<typeof setTimeout> | null = null;
/** Sizes are rounded up to this, which leaves a gap and stops a countdown's
 *  changing digits from moving labels about. */
const SIZE_STEP = 8;

const labelSize = (id: string) => labelSizes.get(id);

export function reportLabelSize(id: string, w: number, h: number): void {
  // An empty label is only its padding.
  const next = w <= 6 || h <= 6 ? null
    : { w: Math.ceil((w + 2) / SIZE_STEP) * SIZE_STEP, h: Math.ceil((h + 2) / SIZE_STEP) * SIZE_STEP };
  const was = labelSizes.get(id);
  if (was !== undefined && was?.w === next?.w && was?.h === next?.h) return;
  labelSizes.set(id, next);
  scheduleReplace();
}

function scheduleReplace(): void {
  if (replaceTimer) return;
  replaceTimer = setTimeout(() => {
    replaceTimer = null;
    if (drawnBoxes) placeDrawn(drawnBoxes);
    if (!routes.size) return;
    const list = [...routes];
    const labels = placeLabels(list.map(([, r]) => r.pts), lastBoxes, list.map(([rid]) => labelSize(rid)));
    publish(new Map(list.map(([rid, r], i) => [rid,
      r.label.x === labels[i].x && r.label.y === labels[i].y ? r : { ...r, label: labels[i] }])));
  }, 60);
}

// ── Labels with routing off ─────────────────────────────────────────────────
// Each link reports the path it draws, and gets back a spot on that very path:
// once it moves (a drag) its label is back at the default until things settle.
interface Drawn { path: string; x: number; y: number }
const drawn = new Map<string, Drawn>();
let drawnSpots = new Map<string, Drawn>();
/** The systems' boxes while routing is off and nothing is mid-drag. */
let drawnBoxes: RouteBox[] | null = null;

/** Place the labels of links drawn the normal way; null stops doing it. */
export function setDrawnLabelBoxes(boxes: RouteBox[] | null): void {
  drawnBoxes = boxes;
  if (boxes) scheduleReplace();
  else if (drawnSpots.size) { drawnSpots = new Map(); subs.forEach((f) => f()); }
}

/** Mid-drag: leave every label where it is until the next boxes come. */
export function pauseDrawnLabels(): void { drawnBoxes = null; }

export function reportDrawnLink(id: string, link: Drawn | null): void {
  if (link) drawn.set(id, link); else drawn.delete(id);
  if (drawnBoxes) scheduleReplace();
}

function placeDrawn(boxes: RouteBox[]): void {
  const list = [...drawn];
  const spots = placeOnPaths(list.map(([, l]) => l), boxes, list.map(([id]) => labelSize(id)));
  drawnSpots = new Map(list.map(([id, l], i) => {
    const was = drawnSpots.get(id), p = spots[i];
    return [id, was?.path === l.path && was.x === p.x && was.y === p.y ? was : { path: l.path, x: p.x, y: p.y }];
  }));
  subs.forEach((f) => f());
}

/** Where a link's label goes while it's drawn along `path`, if moved. */
export function useDrawnLabel(id: string, path: string): RoutePoint | undefined {
  const spot = useSyncExternalStore(subscribe, () => drawnSpots.get(id), () => undefined);
  return spot?.path === path ? spot : undefined;
}

/** An SVG path through the points, with rounded corners. */
export function routePath(pts: RoutePoint[]): string {
  let d = `M ${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1], c = pts[i], n = pts[i + 1];
    const r = Math.min(CORNER, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2);
    const into = towards(c, p, r), out = towards(c, n, r);
    d += ` L ${into.x},${into.y} Q ${c.x},${c.y} ${out.x},${out.y}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x},${last.y}`;
  return d;
}

function towards(from: RoutePoint, to: RoutePoint, dist: number): RoutePoint {
  const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  return { x: from.x + ((to.x - from.x) / len) * dist, y: from.y + ((to.y - from.y) / len) * dist };
}
