import { describe, it, expect } from 'vitest';
import { rangeGrid } from './jumpGraph.js';

const LY = 9.4607e15;

describe('rangeGrid', () => {
  it('finds every system within range, as checking all of them did', () => {
    // Seeded spread across negative and positive coordinates, ~200 ly wide.
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 200 * LY;
    const all = Array.from({ length: 2000 }, (_, id) => ({ id, x: rnd(), y: rnd() / 10, z: rnd() }));
    const dist = (a: typeof all[0], b: typeof all[0]) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) / LY;
    for (const range of [3.5, 7, 20]) {
      const near = rangeGrid(all, range);
      for (const s of all.slice(0, 200)) {
        const want = all.filter((n) => dist(s, n) <= range).map((n) => n.id).sort((a, b) => a - b);
        const got = [...near(s)].filter((n) => dist(s, n) <= range).map((n) => n.id).sort((a, b) => a - b);
        expect(got).toEqual(want);
      }
    }
  });
});
