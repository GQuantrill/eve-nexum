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

}
/** A routed path, and where the link's handles were when it was routed. */
export interface LinkRoute { pts: RoutePoint[]; sx: number; sy: number; tx: number; ty: number }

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
/** The middle of a box's side: where that side's handle is. */
/** One class on every side's pin: the router picks the side. The handles
 *  were chosen for a curve, and a right-angled path often wants another
 *  (top to west, say). A pin can only have one class -- two at the same spot
 *  stop libavoid routing at all -- so a system has either these or the
 *  per-side ones. */
const ANY_SIDE = 5;

export function sidePoint(b: RouteBox, side: Side): RoutePoint {
  return { x: b.x + PIN[side].x * b.w, y: b.y + PIN[side].y * b.h };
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
    shapes.set(b.id, shape);
  }

  const conns: Array<{ id: string; ref: Avoid; s: RoutePoint; t: RoutePoint }> = [];
  for (const l of links) {
    const s = shapes.get(l.source), t = shapes.get(l.target);
    if (!s || !t || l.source === l.target) continue;
    const ref = new Avoid.ConnRef(router,
      new Avoid.ConnEnd(s, boxById.get(l.source)!.overlapping ? PIN[l.sourceRouteSide ?? l.sourceSide].class : ANY_SIDE),
      new Avoid.ConnEnd(t, boxById.get(l.target)!.overlapping ? PIN[l.targetRouteSide ?? l.targetSide].class : ANY_SIDE));
    conns.push({
      id: l.id, ref,
      s: sidePoint(boxById.get(l.source)!, l.sourceSide), t: sidePoint(boxById.get(l.target)!, l.targetSide),
    });
  }

  router.processTransaction();
  const next = new Map<string, LinkRoute>();
  for (const { id, ref, s, t } of conns) {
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
    if (pts.length >= 2 && square) next.set(id, { pts, sx: s.x, sy: s.y, tx: t.x, ty: t.y });
  }
  Avoid.destroy(router);
  publish(next);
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

/** An SVG path through the points with rounded corners, plus where its label
 *  goes: the middle of its longest straight run, the roomiest spot. */
export function routePath(pts: RoutePoint[]): { path: string; labelX: number; labelY: number } {
  let d = `M ${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1], c = pts[i], n = pts[i + 1];
    const r = Math.min(CORNER, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2);
    const into = towards(c, p, r), out = towards(c, n, r);
    d += ` L ${into.x},${into.y} Q ${c.x},${c.y} ${out.x},${out.y}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x},${last.y}`;

  let best = 0, labelX = pts[0].x, labelY = pts[0].y;
  for (let i = 1; i < pts.length; i++) {
    const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (len > best) {
      best = len;
      labelX = (pts[i].x + pts[i - 1].x) / 2;
      labelY = (pts[i].y + pts[i - 1].y) / 2;
    }
  }
  return { path: d, labelX, labelY };
}

function towards(from: RoutePoint, to: RoutePoint, dist: number): RoutePoint {
  const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  return { x: from.x + ((to.x - from.x) / len) * dist, y: from.y + ((to.y - from.y) / len) * dist };
}
