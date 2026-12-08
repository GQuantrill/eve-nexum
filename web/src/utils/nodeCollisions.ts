/**
 * Push overlapping systems apart after a drag (the "Push systems apart" map
 * option). Same idea as React Flow's node-collisions example: find boxes that
 * overlap, nudge them apart along the axis that needs the smaller move, and
 * repeat until nothing overlaps or the passes run out.
 *
 * Unlike the example, the systems just dropped stay exactly where they were
 * put -- they're what the pilot is arranging -- and so do locked systems. Only
 * the others move. Moves land on the snap grid when the map snaps, always
 * rounding away from the system pushing, so snapping can't undo the push.
 */

/** The map option: push systems apart when one is dropped on another. Off by default. */
export const PUSH_APART_KEY = 'nexum.map.pushApart';

export interface CollisionBox {
  id: string;
  x: number; y: number;
  w: number; h: number;
  /** Dropped by the pilot, or locked: never moved. */
  fixed: boolean;
}

export interface CollisionOptions {
  /** Clear space kept between systems. */
  margin?: number;
  /** Snap moves to this grid (0 = no snapping). */
  grid?: number;
  maxPasses?: number;
}

/** New positions for the systems that had to move (others are left out). */
export function resolveCollisions(
  boxes: CollisionBox[],
  { margin = 20, grid = 0, maxPasses = 50 }: CollisionOptions = {},
): Map<string, { x: number; y: number }> {
  const b = boxes.map((x) => ({ ...x }));
  const start = new Map(boxes.map((x) => [x.id, { x: x.x, y: x.y }]));
  // Away from the pusher: up for a push in the positive direction, down otherwise.
  const snapAway = (v: number, dir: number) =>
    !grid ? v : dir > 0 ? Math.ceil(v / grid) * grid : Math.floor(v / grid) * grid;

  for (let pass = 0; pass < maxPasses; pass++) {
    let moved = false;
    for (let i = 0; i < b.length; i++) {
      for (let j = i + 1; j < b.length; j++) {
        const p = b[i], q = b[j];
        if (p.fixed && q.fixed) continue;
        // Overlap on each axis, counting the margin as part of each box.
        const ox = Math.min(p.x + p.w, q.x + q.w) + margin - Math.max(p.x, q.x);
        const oy = Math.min(p.y + p.h, q.y + q.h) + margin - Math.max(p.y, q.y);
        if (ox <= 0 || oy <= 0) continue;
        // Push along the axis that needs the smaller move; p goes the way it
        // already sits relative to q (centres), q the other way.
        const alongX = ox <= oy;
        const pc = alongX ? p.x + p.w / 2 : p.y + p.h / 2;
        const qc = alongX ? q.x + q.w / 2 : q.y + q.h / 2;
        const dir = pc < qc || (pc === qc && p.id < q.id) ? -1 : 1;   // p's way
        const need = alongX ? ox : oy;
        const share = p.fixed || q.fixed ? need : need / 2;
        const shove = (box: typeof p, d: number) => {
          if (alongX) box.x = snapAway(box.x + d * share, d);
          else box.y = snapAway(box.y + d * share, d);
        };
        if (!p.fixed) shove(p, dir);
        if (!q.fixed) shove(q, -dir);
        moved = true;
      }
    }
    if (!moved) break;
  }

  const out = new Map<string, { x: number; y: number }>();
  for (const box of b) {
    const s = start.get(box.id)!;
    if (box.x !== s.x || box.y !== s.y) out.set(box.id, { x: box.x, y: box.y });
  }
  return out;
}
