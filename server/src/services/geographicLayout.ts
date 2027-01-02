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
import { packRegions, type RegionLink } from './regionPack.js';

export interface GeoSystem {
  id: string; eveId: number | null; regionId: number | null;
  px: number | null; py: number | null; locked: boolean; curX: number | null; curY: number | null;
}
/** `type` 'gate' marks a stargate; only those join regions (border gates). */
export interface GeoConnection { sourceId: string; targetId: string; type?: string | null }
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
  // Border tuning. PULL: how far a border system leans to its partner across
  // the border (0.5 = halfway between its own region and the partner).
  // CLEAR: the space kept between two regions' systems when sliding them
  // together. SNUG: how close two joined regions' border systems may get.
  // Tried on Paragon Soul + Esoteria: more pull than 0.6 drags border
  // systems into the neighbouring region.
  const PULL = 0.6, CLEAR = 60, SNUG = 420;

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
  // Each region's middle on the star map (screen-oriented), where its blob goes.
  const centre = new Map<number, { cx: number; cy: number }>();
  for (const [rid, members] of byRegion) {
    centre.set(rid, {
      cx: members.reduce((n, m) => n + m.px!, 0) / members.length,
      cy: -members.reduce((n, m) => n + m.py!, 0) / members.length,
    });
  }
  // Border gates: a stargate between systems of two different regions. Only
  // gates count; a wormhole between regions doesn't tie them together.
  const regionOf = new Map(anchored.map((r) => [r.id, r.regionId!]));
  const border: { a: string; b: string; ra: number; rb: number }[] = [];
  for (const c of connQ.rows) {
    if (c.type !== 'gate') continue;
    const ra = regionOf.get(c.sourceId), rb = regionOf.get(c.targetId);
    if (ra == null || rb == null || ra === rb) continue;
    border.push({ a: c.sourceId, b: c.targetId, ra, rb });
  }
  // A border system's neighbouring regions, as the way to them.
  const facing = new Map<string, Set<number>>();
  const addFacing = (id: string, rid: number) => { const f = facing.get(id); if (f) f.add(rid); else facing.set(id, new Set([rid])); };
  for (const g of border) { addFacing(g.a, g.rb); addFacing(g.b, g.ra); }

  // cx/cy: the region's middle on the star map (screen-oriented), where its blob goes.
  type Blob = { rid: number; pos: Map<string, Pt>; w: number; h: number; cx: number; cy: number };
  const blobs: Blob[] = [];
  for (const [rid, members] of byRegion) {
    const { cx, cy } = centre.get(rid)!;
    if (members.length === 1) {
      blobs.push({ rid, pos: new Map([[members[0].id, { id: members[0].id, x: 0, y: 0 }]]), w: BOX_W, h: BOX_H, cx, cy });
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
    // Border systems go to the edge of the region that faces the region they
    // lead to, just past its last system that way (as on Dotlan), so the gate
    // between two regions is a short hop instead of a line across the map.
    for (const n of nodes) {
      const to = facing.get(n.id);
      if (!to) continue;
      let ux = 0, uy = 0;
      for (const r of to) {
        const o = centre.get(r)!;
        const dx = o.cx - cx, dy = o.cy - cy, d = Math.hypot(dx, dy);
        if (d > 0) { ux += dx / d; uy += dy / d; }
      }
      const ul = Math.hypot(ux, uy);
      if (ul === 0) continue;
      ux /= ul; uy /= ul;
      const far = Math.max(...nodes.filter((m) => !facing.has(m.id)).map((m) => m.x * ux + m.y * uy), n.x * ux + n.y * uy);
      const push = far - (n.x * ux + n.y * uy) + PITCH * 0.6;
      n.x += ux * push; n.y += uy * push;
    }
    deOverlap(nodes);
    const nx = Math.min(...nodes.map((n) => n.x)), ny = Math.min(...nodes.map((n) => n.y));
    const pos = new Map<string, Pt>();
    for (const n of nodes) pos.set(n.id, { id: n.id, x: n.x - nx, y: n.y - ny });
    const w = Math.max(...nodes.map((n) => n.x)) - nx + BOX_W;
    const h = Math.max(...nodes.map((n) => n.y)) - ny + BOX_H;
    blobs.push({ rid, pos, w, h, cx, cy });
  }

  // Level 2 — put each region where it lies in New Eden relative to the
  // others, pushed apart where two would overlap (services/regionPack.ts).
  const placed = new Map<string, Pt>();
  // Regions joined by border gates are pulled together, each side by the
  // middle of its border systems for that neighbour.
  const blobAt = new Map(blobs.map((b, k) => [b.rid, k]));
  const pairs = new Map<string, { a: number; b: number; as: Pt[]; bs: Pt[] }>();
  for (const g of border) {
    let ia = blobAt.get(g.ra)!, ib = blobAt.get(g.rb)!, sa = g.a, sb = g.b;
    if (ia > ib) { [ia, ib] = [ib, ia]; [sa, sb] = [sb, sa]; }
    const key = `${ia}|${ib}`;
    const pr = pairs.get(key) ?? { a: ia, b: ib, as: [], bs: [] };
    pr.as.push(blobs[ia].pos.get(sa)!); pr.bs.push(blobs[ib].pos.get(sb)!);
    pairs.set(key, pr);
  }
  const mid = (ps: Pt[]) => ({
    x: ps.reduce((n, p) => n + p.x, 0) / ps.length + BOX_W / 2,
    y: ps.reduce((n, p) => n + p.y, 0) / ps.length + BOX_H / 2,
  });
  const links: RegionLink[] = [...pairs.values()].map((p) => ({ a: p.a, b: p.b, pa: mid(p.as), pb: mid(p.bs) }));
  const corners = packRegions(blobs, GAP, links);
  blobs.forEach((bl, k) => {
    for (const p of bl.pos.values()) {
      placed.set(p.id, { id: p.id, x: p.x + corners[k].x + MARGIN, y: p.y + corners[k].y + MARGIN });
    }
  });
  // Region rectangles keep two long, slanted regions further apart than
  // their systems need (Paragon Soul and Esoteria lie corner to corner), so
  // now slide each region joined by gates towards its neighbour as one piece,
  // by the systems themselves, stopping before any box comes near another's.
  if (links.length) {
    const members = blobs.map((b) => [...b.pos.keys()]);
    const clear = (k: number, dx: number, dy: number) => {
      const mine = new Set(members[k]);
      for (const id of members[k]) {
        const p = placed.get(id)!;
        const x = p.x + dx, y = p.y + dy;
        for (const o of placed.values()) {
          if (mine.has(o.id)) continue;
          if (Math.abs(o.x - x) < BOX_W + CLEAR && Math.abs(o.y - y) < BOX_H + CLEAR) return false;
        }
      }
      return true;
    };
    const mid2 = (ids: string[]) => ({
      x: ids.reduce((n, id) => n + placed.get(id)!.x, 0) / ids.length,
      y: ids.reduce((n, id) => n + placed.get(id)!.y, 0) / ids.length,
    });
    for (let round = 0; round < 3; round++) {
      for (const pr of pairs.values()) {
        // The smaller region moves to the larger.
        const mover = members[pr.a].length <= members[pr.b].length ? pr.a : pr.b;
        const from = mid2((mover === pr.a ? pr.as : pr.bs).map((q) => q.id));
        const to = mid2((mover === pr.a ? pr.bs : pr.as).map((q) => q.id));
        const vx = to.x - from.x, vy = to.y - from.y, d = Math.hypot(vx, vy);
        const want = d - SNUG;
        if (want <= 0) continue;
        let lo = 0, hi = want / d;
        if (!clear(mover, 0, 0)) continue;
        for (let it = 0; it < 14; it++) {
          const m = (lo + hi) / 2;
          if (clear(mover, vx * m, vy * m)) lo = m; else hi = m;
        }
        if (lo <= 0) continue;
        for (const id of members[mover]) { const q = placed.get(id)!; q.x += vx * lo; q.y += vy * lo; }
      }
    }
  }
  // Border systems settle between the systems they link to, both their own
  // region's and the one across the border, so neither side's links stretch
  // and the gates between two regions don't cross. Everything else holds.
  if (facing.size) {
    // Its own region's neighbours count as one side, the systems across the
    // border as the other, so a system with many links at home still comes
    // halfway to the border.
    const own = new Map<string, string[]>(), across = new Map<string, string[]>();
    const add = (m: Map<string, string[]>, k: string, v: string) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
    for (const c of connQ.rows) {
      if (!placed.has(c.sourceId) || !placed.has(c.targetId)) continue;
      const sameRegion = regionOf.get(c.sourceId) === regionOf.get(c.targetId);
      if (facing.has(c.sourceId)) add(sameRegion ? own : across, c.sourceId, c.targetId);
      if (facing.has(c.targetId)) add(sameRegion ? own : across, c.targetId, c.sourceId);
    }
    const avg = (ids: string[]) => ({
      x: ids.reduce((n, o) => n + placed.get(o)!.x, 0) / ids.length,
      y: ids.reduce((n, o) => n + placed.get(o)!.y, 0) / ids.length,
    });
    for (let it = 0; it < 30; it++) {
      for (const id of facing.keys()) {
        const p = placed.get(id);
        const o = own.get(id), x = across.get(id);
        if (!p || !x) continue;
        const ta = avg(x);
        const t = o ? (() => { const tb = avg(o); return { x: ta.x * PULL + tb.x * (1 - PULL), y: ta.y * PULL + tb.y * (1 - PULL) }; })() : ta;
        p.x = (p.x + t.x) / 2; p.y = (p.y + t.y) / 2;
      }
    }
  }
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
