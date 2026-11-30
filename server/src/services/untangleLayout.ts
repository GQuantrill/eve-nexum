/**
 * The "untangle" layout, as a pure function so it can be tested and timed
 * without a database. Per connected component: a force-directed layout drops
 * crossings, then an orthogonalisation pass nudges most links onto
 * horizontal/vertical so the result reads like a tidy hand-arranged map while
 * staying compact. Normalised to a readable edge length, de-overlapped,
 * shelf-packed. Locked systems stay put and act as obstacles.
 *
 * This runs on the server's only thread, so its cost matters: it used to
 * de-overlap fully (up to 400 sweeps over every pair of systems) after each
 * of 550 orthogonalisation steps, and a 400-system map held the server for
 * about 90 seconds. A few sweeps per step keep systems apart just as well
 * (same overlap count, straightness and edge length in the benchmark) and the
 * full de-overlap still runs at the end: a 500-system map now takes ~2s.
 * Maps over MAX_UNTANGLE_SYSTEMS are refused by the route.
 */

const K      = 300;              // ideal edge length driving the force sim
const CUTOFF = 1200;             // ignore repulsion beyond this; keeps the map compact
const TARGET = 280;              // final edge length after normalisation
export const BOX_W = 245, BOX_H = 160; // nominal node footprint for de-overlap
const GAP    = 400;              // padding between packed components
const MARGIN = 120;
const DEOVERLAP_SWEEPS = 400;
/** De-overlap sweeps after each orthogonalisation step. */
const ORTHO_SWEEPS = 3;
/** Largest map the route will untangle: about 3s of work at this size. */
export const MAX_UNTANGLE_SYSTEMS = 600;

export interface Pt { id: string; x: number; y: number }
export interface LayoutSystem { id: string; locked: boolean; curX: number | null; curY: number | null }
export interface LayoutConnection { sourceId: string; targetId: string }

/**
 * Push overlapping boxes apart until none overlap (or the sweep budget runs
 * out). Fixed boxes never move.
 */
export function deOverlap(nodes: Pt[], fixed?: Set<string>, sweeps = DEOVERLAP_SWEEPS): void {
  for (let iter = 0; iter < sweeps; iter++) {
    let moved = false;
    for (let a = 0; a < nodes.length; a++) {
      for (let b = a + 1; b < nodes.length; b++) {
        const dx = nodes[b].x - nodes[a].x; const dy = nodes[b].y - nodes[a].y;
        const ox = BOX_W - Math.abs(dx); const oy = BOX_H - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;
        const fa = fixed?.has(nodes[a].id) ?? false; const fb = fixed?.has(nodes[b].id) ?? false;
        if (fa && fb) continue;
        const sa = fa ? 0 : (fb ? 1 : 0.5); const sb = fb ? 0 : (fa ? 1 : 0.5);
        if (ox < oy) { const push = ox * (dx < 0 ? -1 : 1); nodes[a].x -= push * sa; nodes[b].x += push * sb; }
        else { const push = oy * (dy < 0 ? -1 : 1); nodes[a].y -= push * sa; nodes[b].y += push * sb; }
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/**
 * New positions for every movable system. Locked systems are returned at
 * their current spot. Positions are rounded.
 */
export function untangleLayout(systems: LayoutSystem[], connections: LayoutConnection[], orthoSweeps = ORTHO_SWEEPS): {
  placed: Map<string, Pt>; movable: Pt[];
} {
  const lockedPos = new Map<string, Pt>();
  for (const r of systems) if (r.locked && r.curX != null && r.curY != null) lockedPos.set(r.id, { id: r.id, x: r.curX, y: r.curY });
  const movableIds = systems.filter((r) => !r.locked).map((r) => r.id);
  const movableSet = new Set(movableIds);

  // Adjacency over movable systems only.
  const adj = new Map<string, string[]>();
  for (const id of movableIds) adj.set(id, []);
  for (const c of connections) {
    if (movableSet.has(c.sourceId) && movableSet.has(c.targetId)) {
      adj.get(c.sourceId)!.push(c.targetId);
      adj.get(c.targetId)!.push(c.sourceId);
    }
  }

  // Connected components via union-find.
  const parent = new Map<string, string>(movableIds.map((id) => [id, id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    while (parent.get(x) !== r) { const nx = parent.get(x)!; parent.set(x, r); x = nx; }
    return r;
  };
  for (const id of movableIds) for (const nb of adj.get(id)!) if (id < nb) parent.set(find(id), find(nb));
  const groups = new Map<string, string[]>();
  for (const id of movableIds) { const r = find(id); const g = groups.get(r); if (g) g.push(id); else groups.set(r, [id]); }

  const blobs = [...groups.values()].map((ids) => layoutComponent(ids, adj, orthoSweeps));

  // Shelf-pack the components into a compact ~square.
  blobs.sort((a, b) => b.h - a.h);
  const targetW = Math.max(BOX_W, Math.sqrt(blobs.reduce((s, b) => s + b.w * b.h, 0)) * 1.4);
  const placed = new Map<string, Pt>();
  let cx = 0, cy = 0, rowH = 0;
  for (const bl of blobs) {
    if (cx > 0 && cx + bl.w > targetW) { cx = 0; cy += rowH + GAP; rowH = 0; }
    for (const p of bl.pos) placed.set(p.id, { id: p.id, x: p.x + cx + MARGIN, y: p.y + cy + MARGIN });
    cx += bl.w + GAP; rowH = Math.max(rowH, bl.h);
  }
  for (const p of lockedPos.values()) placed.set(p.id, p);

  const all = [...placed.values()];
  deOverlap(all, new Set(lockedPos.keys()));
  const movable = all.filter((p) => !lockedPos.has(p.id));
  for (const p of movable) { p.x = Math.round(p.x); p.y = Math.round(p.y); }
  return { placed, movable };
}

/**
 * Force-directed (Fruchterman-Reingold) layout of one component: repulsion
 * spreads all systems apart, edge springs pull neighbours to ~one hop, then
 * normalise so the median edge length is TARGET, orthogonalise, de-overlap,
 * and translate to a (0,0) origin. Returns positions + block size for packing.
 */
function layoutComponent(ids: string[], adj: Map<string, string[]>, orthoSweeps: number): { pos: Pt[]; w: number; h: number } {
  const N = ids.length;
  const idx = new Map(ids.map((id, i) => [id, i]));
  const GA = Math.PI * (3 - Math.sqrt(5)); // golden-angle spiral seed (deterministic)
  const P: (Pt & { dx: number; dy: number })[] = ids.map((id, i) => {
    const r = K * 0.6 * Math.sqrt(i + 1);
    return { id, x: Math.cos(i * GA) * r, y: Math.sin(i * GA) * r, dx: 0, dy: 0 };
  });
  if (N > 1) {
    let temp = K * 1.6;
    for (let it = 0; it < 700; it++) {
      for (const p of P) { p.dx = 0; p.dy = 0; }
      // Repulsion only acts within CUTOFF, so only pairs in neighbouring
      // CUTOFF-sized cells can contribute.
      for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) {
        const dx = P[a].x - P[b].x, dy = P[a].y - P[b].y, d = Math.hypot(dx, dy) || 0.01;
        if (d > CUTOFF) continue;
        const f = (K * K) / d, ux = dx / d, uy = dy / d;
        P[a].dx += ux * f; P[a].dy += uy * f; P[b].dx -= ux * f; P[b].dy -= uy * f;
      }
      for (const id of ids) for (const nb of adj.get(id)!) if (id < nb) {
        const A = P[idx.get(id)!], B = P[idx.get(nb)!];
        const dx = A.x - B.x, dy = A.y - B.y, d = Math.hypot(dx, dy) || 0.01;
        const f = (d * d) / K, ux = dx / d, uy = dy / d;
        A.dx -= ux * f; A.dy -= uy * f; B.dx += ux * f; B.dy += uy * f;
      }
      for (const p of P) { p.dx += -p.x * 0.015; p.dy += -p.y * 0.015; } // mild centring gravity
      for (const p of P) { const d = Math.hypot(p.dx, p.dy) || 0.01; p.x += (p.dx / d) * Math.min(d, temp); p.y += (p.dy / d) * Math.min(d, temp); }
      temp *= 0.992;
    }
    // Normalise so the median edge length is TARGET (uniform scale preserves
    // the crossing count and the shape).
    const el: number[] = [];
    for (const id of ids) for (const nb of adj.get(id)!) if (id < nb) {
      const A = P[idx.get(id)!], B = P[idx.get(nb)!];
      el.push(Math.hypot(A.x - B.x, A.y - B.y));
    }
    el.sort((a, b) => a - b);
    const med = el.length ? el[el.length >> 1] : TARGET;
    const s = med > 0 ? TARGET / med : 1;
    for (const p of P) { p.x *= s; p.y *= s; }
  }
  // Orthogonalisation: nudge each edge's endpoints toward a shared axis so
  // most links become horizontal/vertical (the aligned "hand-arranged" look)
  // while staying compact. A soft pass aligns everything it can; the second
  // "crisp" pass only snaps edges already near an axis, leaving genuine
  // diagonal cross-links alone (forcing those just reintroduces stretch).
  const orthoPass = (iters: number, damp: number, onlyNear: boolean) => {
    for (let it = 0; it < iters; it++) {
      const mvx = new Float64Array(N), mvy = new Float64Array(N), mvn = new Int32Array(N);
      for (const id of ids) for (const nb of adj.get(id)!) if (id < nb) {
        const A = P[idx.get(id)!], B = P[idx.get(nb)!];
        const dx = B.x - A.x, dy = B.y - A.y;
        if (onlyNear) {
          const ang = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
          if (ang >= 25 && ang <= 65) continue; // leave genuine diagonals
        }
        const iu = idx.get(id)!, iv = idx.get(nb)!;
        if (Math.abs(dx) >= Math.abs(dy)) { const mY = (A.y + B.y) / 2; mvy[iu] += mY - A.y; mvn[iu]++; mvy[iv] += mY - B.y; mvn[iv]++; }
        else { const mX = (A.x + B.x) / 2; mvx[iu] += mX - A.x; mvn[iu]++; mvx[iv] += mX - B.x; mvn[iv]++; }
      }
      for (let i = 0; i < N; i++) if (mvn[i]) { P[i].x += (damp * mvx[i]) / mvn[i]; P[i].y += (damp * mvy[i]) / mvn[i]; }
      deOverlap(P, undefined, orthoSweeps);
    }
  };
  if (N > 2) { orthoPass(400, 0.8, false); orthoPass(150, 0.9, true); }
  deOverlap(P);
  let nx = Infinity, ny = Infinity, mx = -Infinity, my = -Infinity;
  for (const p of P) { nx = Math.min(nx, p.x); ny = Math.min(ny, p.y); mx = Math.max(mx, p.x); my = Math.max(my, p.y); }
  const pos = P.map((p) => ({ id: p.id, x: Math.round(p.x - nx), y: Math.round(p.y - ny) }));
  return { pos, w: mx - nx + BOX_W, h: my - ny + BOX_H };
}
