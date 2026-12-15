import { describe, it, expect } from 'vitest';
import { untangleLayout, deOverlap, BOX_W, BOX_H, MAX_UNTANGLE_SYSTEMS } from './untangleLayout.js';

// A random tree with some cross-links, the shape of a real chain map.
function graph(n: number, seed = 7) {
  let s = seed;
  const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const systems = Array.from({ length: n }, (_, i) => ({
    id: `s${String(i).padStart(4, '0')}`, locked: false, curX: r() * 3000, curY: r() * 3000,
  }));
  const conns: { sourceId: string; targetId: string }[] = [];
  for (let i = 1; i < n; i++) conns.push({ sourceId: systems[Math.floor(r() * i)].id, targetId: systems[i].id });
  for (let i = 0; i < n / 10; i++) conns.push({ sourceId: systems[Math.floor(r() * n)].id, targetId: systems[Math.floor(r() * n)].id });
  return { systems, conns };
}

const overlaps = (pts: { x: number; y: number }[]) => {
  let n = 0;
  for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++)
    if (Math.abs(pts[a].x - pts[b].x) < BOX_W - 1 && Math.abs(pts[a].y - pts[b].y) < BOX_H - 1) n++;
  return n;
};

describe('untangle layout', () => {
  it('lays a chain out with no overlaps', () => {
    const { systems, conns } = graph(60);
    const { placed, movable } = untangleLayout(systems, conns);
    expect(movable).toHaveLength(60);
    expect(overlaps([...placed.values()])).toBe(0);
  });

  it('leaves locked systems where they are', () => {
    const { systems, conns } = graph(30);
    systems[3] = { ...systems[3], locked: true, curX: 1234, curY: 567 };
    const { placed, movable } = untangleLayout(systems, conns);
    expect(placed.get(systems[3].id)).toEqual({ id: systems[3].id, x: 1234, y: 567 });
    expect(movable.find((p) => p.id === systems[3].id)).toBeUndefined();
  });

  it('lays a locked system\'s group out round it, not far away', () => {
    // A locked home far from the origin with a 20-system chain hanging off it.
    const { systems, conns } = graph(21);
    systems[0] = { ...systems[0], locked: true, curX: 8000, curY: 6000 };
    const { placed } = untangleLayout(systems, conns);
    const pts = [...placed.values()];
    expect(overlaps(pts)).toBe(0);
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    expect(Math.hypot(cx - 8000, cy - 6000)).toBeLessThan(900);
    // Each of home's own neighbours sits about one link from it.
    for (const c of conns.filter((c) => c.sourceId === systems[0].id)) {
      const q = placed.get(c.targetId)!;
      expect(Math.hypot(q.x - 8000, q.y - 6000)).toBeLessThan(700);
    }
    const el = conns.map((c) => { const a = placed.get(c.sourceId)!, b = placed.get(c.targetId)!; return Math.hypot(a.x - b.x, a.y - b.y); }).sort((a, b) => a - b);
    expect(el[el.length >> 1]).toBeLessThan(500);
  });

  it('never puts anything on a locked system, and packs loose groups clear of them', () => {
    const a = graph(15, 3), b = graph(12, 11);
    const systems = [
      ...a.systems,
      ...b.systems.map((s) => ({ ...s, id: `b${s.id}` })),
      { id: 'L1', locked: true, curX: 150, curY: 150 },
      { id: 'L2', locked: true, curX: 700, curY: 150 },
    ];
    const conns = [
      ...a.conns,
      ...b.conns.map((c) => ({ sourceId: `b${c.sourceId}`, targetId: `b${c.targetId}` })),
      { sourceId: 'L1', targetId: a.systems[0].id },
    ];
    const { placed } = untangleLayout(systems, conns);
    expect(overlaps([...placed.values()])).toBe(0);
    expect(placed.get('L1')).toEqual({ id: 'L1', x: 150, y: 150 });
    expect(placed.get('L2')).toEqual({ id: 'L2', x: 700, y: 150 });
    // The group with no locked system goes below the locked ones' row.
    for (const s of b.systems) expect(placed.get(`b${s.id}`)!.y).toBeGreaterThan(150 + BOX_H);
  });

  it('handles the largest allowed map in a few seconds', () => {
    // It runs on the server's only thread: this used to take minutes.
    const { systems, conns } = graph(MAX_UNTANGLE_SYSTEMS);
    const t = performance.now();
    untangleLayout(systems, conns);
    expect(performance.now() - t).toBeLessThan(10_000);
  }, 30_000);

  it('de-overlap never moves fixed boxes', () => {
    const pts = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 10, y: 10 }];
    deOverlap(pts, new Set(['a']));
    expect(pts[0]).toEqual({ id: 'a', x: 0, y: 0 });
    expect(overlaps(pts)).toBe(0);
  });
});
