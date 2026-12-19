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
  const labels = placeLabels([...next.values()].map((r) => r.pts), boxes);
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

/** Room a link's stack of labels takes, about. */
const LABEL_W = 64, LABEL_H = 100;

/** A spot for each route's label: the middle of its longest straight run, the
 *  roomiest, unless that lands on another link's label or a system. Then the
 *  first clear spot along its runs, longest first; failing that, one clear of
 *  other labels; failing that, the middle after all. */
export function placeLabels(routes: RoutePoint[][], boxes: RouteBox[]): RoutePoint[] {
  const placed: RoutePoint[] = [];
  const clearOfLabels = (p: RoutePoint) =>
    placed.every((q) => Math.abs(p.x - q.x) >= LABEL_W || Math.abs(p.y - q.y) >= LABEL_H);
  const clearOfBoxes = (p: RoutePoint) => boxes.every((b) =>
    p.x + LABEL_W / 2 <= b.x || p.x - LABEL_W / 2 >= b.x + b.w || p.y + LABEL_H / 2 <= b.y || p.y - LABEL_H / 2 >= b.y + b.h);
  for (const pts of routes) {
    const runs = pts.slice(1)
      .map((b, i) => ({ a: pts[i], b, len: Math.hypot(b.x - pts[i].x, b.y - pts[i].y) }))
      .sort((r, s) => s.len - r.len);
    const spots = runs.flatMap(({ a, b }) => [0.5, 0.35, 0.65, 0.2, 0.8]
      .map((f) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f })));
    const free = spots.filter(clearOfLabels);
    placed.push(free.find(clearOfBoxes) ?? free[0] ?? spots[0] ?? pts[0]);
  }
  return placed;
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
