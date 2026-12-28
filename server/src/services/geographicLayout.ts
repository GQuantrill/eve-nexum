/**
 * The "tidy" (geographic) layout, as a pure function so it can run in a
 * worker thread (services/layoutRunner.ts) and be tested without a database.
 * EVE geography only means something *within* a region, so each region's
 * resolved K-space systems are laid out in their true local shape, the region
 * blobs are placed where they lie in New Eden (services/regionPack.ts), and
 * wormhole / unresolved systems go next to whatever they connect to. Locked
 * systems stay put. With `onlyIds`, only those systems move (the rest are held
 * like locked ones) and the group lands where it already was.
 */
import { packRegions } from './regionPack.js';

export interface GeoSystem {
  id: string; eveId: number | null; regionId: number | null;
  px: number | null; py: number | null; locked: boolean; curX: number | null; curY: number | null;
}
export interface GeoConnection { sourceId: string; targetId: string }
type Pt = { id: string; x: number; y: number };

export function geographicLayout(rows: GeoSystem[], conns: GeoConnection[], onlyIds: string[] | null): {
  placed: Map<string, Pt>; movable: Pt[];
} {
  const only = onlyIds ? new Set(onlyIds) : null;
  const sysRows = only ? rows.map((r) => (only.has(r.id) ? r : { ...r, locked: true })) : rows;
  const connQ = { rows: conns };
  const PITCH  = 340;             // target gap between neighbouring systems
  const BOX_W  = 270, BOX_H = 175; // nominal node footprint for de-overlap
  const GAP    = 190;             // padding between packed region blobs
  const MARGIN = 120;

  // Push apart any pair whose nominal boxes intersect, along the shallower
  // axis. `fixed` ids never move (locked systems). O(n^2) per pass; n small.
  const deOverlap = (nodes: Pt[], fixed?: Set<string>) => {
    for (let iter = 0; iter < 400; iter++) {
      let moved = false;
      for (let a = 0; a < nodes.length; a++) {
        for (let b = a + 1; b < nodes.length; b++) {
          const dx = nodes[b].x - nodes[a].x;
          const dy = nodes[b].y - nodes[a].y;
          const ox = BOX_W - Math.abs(dx);
          const oy = BOX_H - Math.abs(dy);
          if (ox <= 0 || oy <= 0) continue;
          const fa = fixed?.has(nodes[a].id) ?? false;
          const fb = fixed?.has(nodes[b].id) ?? false;
          if (fa && fb) continue;
          const sa = fa ? 0 : (fb ? 1 : 0.5);
          const sb = fb ? 0 : (fa ? 1 : 0.5);
          if (ox < oy) {
            const push = ox * (dx < 0 ? -1 : 1);
            nodes[a].x -= push * sa; nodes[b].x += push * sb;
          } else {
            const push = oy * (dy < 0 ? -1 : 1);
            nodes[a].y -= push * sa; nodes[b].y += push * sb;
          }
          moved = true;
        }
      }
      if (!moved) break;
    }
  };

  // Partition: anchored (resolved K-space with a real SDE position -> region
  // layout), locked (user-pinned, never moved), floating (wormhole / unresolved
  // -> placed by their connections).
  const anchored = sysRows.filter((r) => !r.locked && r.eveId != null && r.eveId < 31000000 && r.px != null && r.py != null && r.regionId != null);
  const anchoredIds = new Set(anchored.map((r) => r.id));
  const lockedPos = new Map<string, Pt>();
  for (const r of sysRows) if (r.locked && r.curX != null && r.curY != null) lockedPos.set(r.id, { id: r.id, x: r.curX, y: r.curY });

  // Level 1 — lay out each region in its true local shape.
  const byRegion = new Map<number, typeof anchored>();
  for (const r of anchored) {
    const g = byRegion.get(r.regionId!);
    if (g) g.push(r); else byRegion.set(r.regionId!, [r]);
  }
  // cx/cy: the region's middle on the star map (screen-oriented), where its blob goes.
  type Blob = { pos: Map<string, Pt>; w: number; h: number; cx: number; cy: number };
  const blobs: Blob[] = [];
  for (const members of byRegion.values()) {
    const cx = members.reduce((n, m) => n + m.px!, 0) / members.length;
    const cy = -members.reduce((n, m) => n + m.py!, 0) / members.length;
    if (members.length === 1) {
      blobs.push({ pos: new Map([[members[0].id, { id: members[0].id, x: 0, y: 0 }]]), w: BOX_W, h: BOX_H, cx, cy });
      continue;
    }
    const minX = Math.min(...members.map((m) => m.px!));
    const maxY = Math.max(...members.map((m) => m.py!));
    const nn: number[] = [];
    for (let a = 0; a < members.length; a++) {
      let best = Infinity;
      for (let b = 0; b < members.length; b++) {
        if (a === b) continue;
        const d = Math.hypot(members[a].px! - members[b].px!, members[a].py! - members[b].py!);
        if (d > 0 && d < best) best = d;
      }
      if (best < Infinity) nn.push(best);
    }
    nn.sort((a, b) => a - b);
    const med = nn.length ? nn[Math.floor(nn.length / 2)] : 0;
    const scale = med > 0 ? PITCH / med : PITCH;
    const nodes: Pt[] = members.map((m, k) => ({
      id: m.id,
      x: (m.px! - minX) * scale + (k % 5) - 2,
      y: (maxY - m.py!) * scale + (Math.floor(k / 5) % 5) - 2, // flip Y: SDE grows up, screen grows down
    }));
    deOverlap(nodes);
    const nx = Math.min(...nodes.map((n) => n.x)), ny = Math.min(...nodes.map((n) => n.y));
    const pos = new Map<string, Pt>();
    for (const n of nodes) pos.set(n.id, { id: n.id, x: n.x - nx, y: n.y - ny });
    const w = Math.max(...nodes.map((n) => n.x)) - nx + BOX_W;
    const h = Math.max(...nodes.map((n) => n.y)) - ny + BOX_H;
    blobs.push({ pos, w, h, cx, cy });
  }

  // Level 2 — put each region where it lies in New Eden relative to the
  // others, pushed apart where two would overlap (services/regionPack.ts).
  const placed = new Map<string, Pt>();
  const corners = packRegions(blobs, GAP);
  blobs.forEach((bl, k) => {
    for (const p of bl.pos.values()) {
      placed.set(p.id, { id: p.id, x: p.x + corners[k].x + MARGIN, y: p.y + corners[k].y + MARGIN });
    }
  });
  // Tidying a selection: put the laid-out regions where the selection was
  // (its top-left corner), not at the map's top left.
  if (only && placed.size) {
    const was = sysRows.filter((r) => placed.has(r.id) && r.curX != null && r.curY != null);
    if (was.length) {
      const dx = Math.min(...was.map((r) => r.curX!)) - Math.min(...[...placed.values()].map((p) => p.x));
      const dy = Math.min(...was.map((r) => r.curY!)) - Math.min(...[...placed.values()].map((p) => p.y));
      for (const p of placed.values()) { p.x += dx; p.y += dy; }
    }
  }
  for (const p of lockedPos.values()) placed.set(p.id, p); // fixed reference points

  // Floating — place wormhole / unresolved systems by their connections,
  // repeating so multi-hop chains settle next to their entry point.
  const neighbors = new Map<string, string[]>();
  const addNb = (a: string, b: string) => { const l = neighbors.get(a); if (l) l.push(b); else neighbors.set(a, [b]); };
  for (const c of connQ.rows) { addNb(c.sourceId, c.targetId); addNb(c.targetId, c.sourceId); }
  const floating = sysRows.filter((r) => !r.locked && !anchoredIds.has(r.id));
  for (let pass = 0; pass < 12; pass++) {
    let progressed = false;
    for (const f of floating) {
      if (placed.has(f.id)) continue;
      const known = (neighbors.get(f.id) ?? []).map((n) => placed.get(n)).filter((p): p is Pt => !!p);
      if (!known.length) continue;
      const mx = known.reduce((s, p) => s + p.x, 0) / known.length;
      const my = known.reduce((s, p) => s + p.y, 0) / known.length;
      placed.set(f.id, { id: f.id, x: mx + BOX_W, y: my + 40 });
      progressed = true;
    }
    if (!progressed) break;
  }
  // Anything still unplaced (disconnected, or a map with no K-space anchors at
  // all) drops into a grid below everything so it's never lost off-canvas.
  const leftover = floating.filter((f) => !placed.has(f.id));
  if (leftover.length) {
    const ref = only ? [...placed.values()].filter((p) => only.has(p.id)) : [...placed.values()];
    // A selection with nothing placed to sit below (no K-space, nothing
    // linked outside it) stays where it was: its grid starts at its old top
    // left, not the map's.
    const was = only && !ref.length ? leftover.filter((f) => f.curX != null && f.curY != null) : [];
    const baseY = was.length ? Math.min(...was.map((f) => f.curY!))
      : (ref.length ? Math.max(...ref.map((p) => p.y)) : 0) + BOX_H + GAP;
    const baseX = was.length ? Math.min(...was.map((f) => f.curX!))
      : only && ref.length ? Math.min(...ref.map((p) => p.x)) : MARGIN;
    const cols = Math.max(1, Math.ceil(Math.sqrt(leftover.length)));
    leftover.forEach((f, k) => placed.set(f.id, { id: f.id, x: baseX + (k % cols) * BOX_W, y: baseY + Math.floor(k / cols) * BOX_H }));
  }

  // Final de-overlap over everything (locked stay fixed), then persist the
  // non-locked systems we positioned.
  const all = [...placed.values()];
  deOverlap(all, new Set(lockedPos.keys()));
  const movable = all.filter((p) => !lockedPos.has(p.id));
  for (const p of movable) { p.x = Math.round(p.x); p.y = Math.round(p.y); }
  return { placed, movable };
}
