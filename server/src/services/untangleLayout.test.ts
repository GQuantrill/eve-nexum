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
