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
export interface RouteBox { id: string; x: number; y: number; w: number; h: number }
export type Side = 'top' | 'right' | 'bottom' | 'left';
export interface RouteLink { id: string; source: string; target: string; sourceSide: Side; targetSide: Side }

// ── Store of routed paths ───────────────────────────────────────────────────
let routes = new Map<string, RoutePoint[]>();
const subs = new Set<() => void>();
function publish(next: Map<string, RoutePoint[]>): void {
  routes = next;
  subs.forEach((f) => f());
}
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };

/** The routed path for a link, or undefined to draw it the normal way. */
export function useLinkRoute(id: string): RoutePoint[] | undefined {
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
  for (const b of boxes) {
    const shape = new Avoid.ShapeRef(router, new Avoid.Rectangle(
      new Avoid.Point(b.x, b.y), new Avoid.Point(b.x + b.w, b.y + b.h)));
    // A pin in the middle of each side, leaving that way only (as the handles do).
    for (const side of Object.keys(PIN) as Side[]) {
      const p = PIN[side];
      const pin = new Avoid.ShapeConnectionPin(shape, p.class, p.x, p.y, true, 0, dir[side]);
      // Pins are exclusive by default (one link each); a side often has several.
      pin.setExclusive(false);
    }
    shapes.set(b.id, shape);
  }

  const conns: Array<{ id: string; ref: Avoid }> = [];
  for (const l of links) {
    const s = shapes.get(l.source), t = shapes.get(l.target);
    if (!s || !t || l.source === l.target) continue;
    const ref = new Avoid.ConnRef(router,
      new Avoid.ConnEnd(s, PIN[l.sourceSide].class), new Avoid.ConnEnd(t, PIN[l.targetSide].class));
    conns.push({ id: l.id, ref });
  }

  router.processTransaction();
  const next = new Map<string, RoutePoint[]>();
  for (const { id, ref } of conns) {
    const line = ref.displayRoute();
    const pts: RoutePoint[] = [];
    for (let i = 0; i < line.size(); i++) {
      const p = line.get_ps(i);
      pts.push({ x: p.x, y: p.y });
    }
    if (pts.length >= 2) next.set(id, pts);
  }
  Avoid.destroy(router);
  publish(next);
}

// ── Drawing a route ─────────────────────────────────────────────────────────
const CORNER = 8;

/** Whether a route still fits the link's ends (within a few pixels). */
export function routeFits(pts: RoutePoint[], sx: number, sy: number, tx: number, ty: number): boolean {
  const a = pts[0], b = pts[pts.length - 1];
  const near = (p: RoutePoint, x: number, y: number) => Math.abs(p.x - x) <= 12 && Math.abs(p.y - y) <= 12;
  return near(a, sx, sy) && near(b, tx, ty);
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
