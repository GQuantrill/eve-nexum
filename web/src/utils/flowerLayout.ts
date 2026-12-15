// "Redraw map" for flower placement: lays the whole chain out as a tree.
//
// Flower placement only decides where ONE new system goes, next to the one it
// was jumped from, so a chain built up over a session still ends up tangled.
// This redraws all of it the same way: home (or the chain's first system)
// stays where it is, each hop out is one column further in the placement
// direction, and a system sits level with the middle of its branches -- the
// shape flower placement aims for, applied to the whole chain at once.
// Locked systems never move: each grows its own nearest branches from where
// it is, and nothing is placed on top of one.

import type { PlacementDirection } from '../hooks/useLocationTracking';

export interface LayoutSystem {
  id: string;
  position: { x: number; y: number };
  isHome?: boolean;
  locked?: boolean;
}
export interface LayoutConnection { sourceId: string; targetId: string }

export interface FlowerLayoutOpts {
  direction: PlacementDirection;
  /** One column / row step, node size plus gap. */
  stepX: number;
  stepY: number;
}

/** New positions for every system that moves. Locked systems never move, and
 *  nothing is placed on top of one. */
export function flowerLayout(
  systems: LayoutSystem[],
  connections: LayoutConnection[],
  { direction, stepX, stepY }: FlowerLayoutOpts,
): Map<string, { x: number; y: number }> {
  const byId = new Map(systems.map((s) => [s.id, s]));
  const adj = new Map<string, string[]>(systems.map((s) => [s.id, []]));
  for (const c of connections) {
    if (!byId.has(c.sourceId) || !byId.has(c.targetId) || c.sourceId === c.targetId) continue;
    adj.get(c.sourceId)!.push(c.targetId);
    adj.get(c.targetId)!.push(c.sourceId);
  }

  // Main axis = the direction columns grow in; cross axis = along a column.
  const horizontal = direction === 'east' || direction === 'west';
  const sign = direction === 'west' || direction === 'north' ? -1 : 1;
  const main = (p: { x: number; y: number }) => (horizontal ? p.x : p.y) * sign;
  const cross = (p: { x: number; y: number }) => (horizontal ? p.y : p.x);
  const mainStep = horizontal ? stepX : stepY;
  const crossStep = horizontal ? stepY : stepX;
  const toXY = (m: number, c: number) =>
    horizontal ? { x: m * sign, y: c } : { x: c, y: m * sign };

  // Connected components, each rooted at home if it holds it, else at the
  // system furthest "back" (where a chain was started from).
  const seen = new Set<string>();
  const components: string[][] = [];
  const ordered = [...systems].sort((a, b) => main(a.position) - main(b.position) || cross(a.position) - cross(b.position));
  for (const s of ordered) {
    if (seen.has(s.id)) continue;
    const comp: string[] = [];
    const stack = [s.id];
    seen.add(s.id);
    while (stack.length) {
      const id = stack.pop()!;
      comp.push(id);
      for (const n of adj.get(id)!) if (!seen.has(n)) { seen.add(n); stack.push(n); }
    }
    components.push(comp);
  }

  const out = new Map<string, { x: number; y: number }>();
  const occupied: { m: number; c: number }[] = systems
    .filter((s) => s.locked)
    .map((s) => ({ m: main(s.position), c: cross(s.position) }));
  const clashes = (m: number, c: number) =>
    occupied.some((o) => Math.abs(o.m - m) < mainStep * 0.9 && Math.abs(o.c - c) < crossStep * 0.9);

  // Components after the first go below everything laid out so far.
  let nextFreeCross: number | null = null;

  for (const comp of components) {
    if (comp.length === 1 && components.length > 1 && byId.get(comp[0])!.locked) continue;
    // Home roots its component; failing that a locked system (it can't move,
    // so the chain grows from it), else the system furthest "back".
    const back = (ids: string[]) => ids.reduce((a, b) => (main(byId.get(b)!.position) < main(byId.get(a)!.position) ? b : a));
    const lockedIn = comp.filter((id) => byId.get(id)!.locked);
    const root = comp.find((id) => byId.get(id)!.isHome) ?? (lockedIn.length ? back(lockedIn) : back(comp));
    // Every locked system grows its own branches from where it is: a system
    // hangs off whichever of the root and the locked systems is fewest hops
    // away, so branches stay beside the locked system they lead from rather
    // than wherever the root's tree would have put them.
    const sources = [root, ...lockedIn.filter((id) => id !== root)];

    // BFS forest: each system hangs off the first system it was reached from.
    // Children keep their current order along the column, so the redraw
    // stays close to what the pilot already knows.
    const children = new Map<string, string[]>();
    const depth = new Map<string, number>(sources.map((id) => [id, 0]));
    const queue = [...sources];
    while (queue.length) {
      const id = queue.shift()!;
      const kids = adj.get(id)!.filter((n) => !depth.has(n));
      for (const k of kids) depth.set(k, depth.get(id)! + 1);
      kids.sort((a, b) => cross(byId.get(a)!.position) - cross(byId.get(b)!.position));
      children.set(id, kids);
      queue.push(...kids);
    }

    // Rows, packed like a tidy tree: each branch is laid out on its own, then
    // slid up against the branch before it as far as it will go without two
    // systems in the SAME column coming closer than a row. Branches in
    // different columns can share rows, so one bushy branch no longer pushes
    // every later sibling down past all of its leaves. A parent sits level
    // with the middle of its first and last child.
    type Contour = Map<number, { lo: number; hi: number }>; // by depth below the branch root
    const pack = (id: string): { rows: Map<string, number>; contour: Contour } => {
      const kids = children.get(id)!;
      if (kids.length === 0) {
        return { rows: new Map([[id, 0]]), contour: new Map([[0, { lo: 0, hi: 0 }]]) };
      }
      const rows = new Map<string, number>();
      const acc: Contour = new Map();
      const kidRows: number[] = [];
      for (const k of kids) {
        const sub = pack(k);
        let shift = -Infinity;
        for (const [d, c] of sub.contour) {
          const a = acc.get(d);
          if (a) shift = Math.max(shift, a.hi + 1 - c.lo);
        }
        if (shift === -Infinity) shift = 0;
        for (const [n, r] of sub.rows) rows.set(n, r + shift);
        for (const [d, c] of sub.contour) {
          const a = acc.get(d);
          acc.set(d, a ? { lo: Math.min(a.lo, c.lo + shift), hi: Math.max(a.hi, c.hi + shift) }
                       : { lo: c.lo + shift, hi: c.hi + shift });
        }
        kidRows.push(shift);
      }
      const mid = (kidRows[0] + kidRows[kidRows.length - 1]) / 2;
      const out = new Map<string, number>([[id, 0]]);
      for (const [n, r] of rows) out.set(n, r - mid);
      const contour: Contour = new Map([[0, { lo: 0, hi: 0 }]]);
      for (const [d, c] of acc) contour.set(d + 1, { lo: c.lo - mid, hi: c.hi - mid });
      return { rows: out, contour };
    };

    // Locked systems' trees first, so they claim the space round them; the
    // root's last. A locked system stays put; an unlocked root stays put in
    // the first component, later ones start below everything laid out.
    let maxCross = -Infinity;
    for (const id of lockedIn) maxCross = Math.max(maxCross, cross(byId.get(id)!.position));
    for (const src of [...sources.slice(1), sources[0]]) {
      const rows = pack(src).rows;
      const srcPos = byId.get(src)!.position;
      const srcMain = main(srcPos);
      const inPlace = byId.get(src)!.locked || nextFreeCross == null;
      // Below everything so far: the tree's top row lands on nextFreeCross.
      const crossOrigin = inPlace ? cross(srcPos) : nextFreeCross! - Math.min(...rows.values()) * crossStep;
      for (const [id, r] of rows) {
        const sys = byId.get(id)!;
        if (sys.locked) continue;
        const m = srcMain + depth.get(id)! * mainStep;
        let c = crossOrigin + r * crossStep;
        // Step past a locked or already-placed system rather than land on it.
        while (clashes(m, c)) c += crossStep;
        occupied.push({ m, c });
        maxCross = Math.max(maxCross, c);
        const p = toXY(m, c);
        if (p.x !== sys.position.x || p.y !== sys.position.y) out.set(id, p);
      }
    }
    nextFreeCross = Math.max(nextFreeCross ?? -Infinity, maxCross) + crossStep * 2;
  }
  return out;
}
