import { describe, it, expect } from 'vitest';
import { geographicLayout, type GeoSystem } from './geographicLayout.js';
import { runLayout, LayoutBusyError } from './layoutRunner.js';

const sys = (id: string, o: Partial<GeoSystem> = {}): GeoSystem => ({
  id, eveId: null, regionId: null, px: null, py: null, locked: false, curX: 0, curY: 0, ...o,
});
const overlaps = (ps: Array<{ x: number; y: number }>) => {
  let n = 0;
  for (let a = 0; a < ps.length; a++) for (let b = a + 1; b < ps.length; b++) {
    if (Math.abs(ps[a].x - ps[b].x) < 269 && Math.abs(ps[a].y - ps[b].y) < 174) n++;
  }
  return n;
};

// Two regions of K-space, a wormhole chain off one of them, a locked system.
const systems: GeoSystem[] = [
  sys('a1', { eveId: 30000001, regionId: 1, px: 0, py: 0 }),
  sys('a2', { eveId: 30000002, regionId: 1, px: 10, py: 0 }),
  sys('a3', { eveId: 30000003, regionId: 1, px: 0, py: 10 }),
  sys('b1', { eveId: 30000101, regionId: 2, px: 500, py: 0 }),
  sys('b2', { eveId: 30000102, regionId: 2, px: 510, py: 5 }),
  sys('w1', { eveId: 31000001 }),
  sys('w2', { eveId: 31000002 }),
  sys('L', { locked: true, curX: 5000, curY: 5000 }),
];
const connections = [
  { sourceId: 'a1', targetId: 'w1' }, { sourceId: 'w1', targetId: 'w2' }, { sourceId: 'b1', targetId: 'a2' },
];

describe('geographicLayout', () => {
  it('moves every unlocked system, keeps the locked one, and nothing overlaps', () => {
    const { placed, movable } = geographicLayout(systems, connections, null);
    expect(movable.map((p) => p.id).sort()).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'w1', 'w2']);
    expect(placed.get('L')).toMatchObject({ x: 5000, y: 5000 });
    expect(overlaps([...placed.values()])).toBe(0);
    for (const p of movable) expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
    // Region 2 lies east of region 1 on the star map, and stays east.
    expect(placed.get('b1')!.x).toBeGreaterThan(placed.get('a1')!.x);
  });

  it('pulls two regions joined by a border gate together, and a wormhole does not', () => {
    // Two regions, far apart on the star map, each a short line of gates.
    // West: w0..w4 (w4 is its east end); east: e0..e4 (e0 its west end).
    const rs: GeoSystem[] = [];
    const cs: { sourceId: string; targetId: string; type?: string }[] = [];
    for (let k = 0; k < 5; k++) {
      rs.push(sys(`w${k}`, { eveId: 30000200 + k, regionId: 1, px: k * 10, py: (k % 2) * 10 }));
      rs.push(sys(`e${k}`, { eveId: 30000300 + k, regionId: 2, px: 400 + k * 10, py: (k % 2) * 10 }));
      if (k) { cs.push({ sourceId: `w${k - 1}`, targetId: `w${k}`, type: 'gate' }); cs.push({ sourceId: `e${k - 1}`, targetId: `e${k}`, type: 'gate' }); }
    }
    // The border gate joins the middle of each region, as on the real map.
    const len = (type: string) => {
      const { placed } = geographicLayout(rs, [...cs, { sourceId: 'w2', targetId: 'e2', type }], null);
      const a = placed.get('w2')!, b = placed.get('e2')!;
      expect(overlaps([...placed.values()])).toBe(0);
      expect(placed.get('e0')!.x).toBeGreaterThan(placed.get('w4')!.x - 300); // east stays east
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const gate = len('gate'), wormhole = len('wormhole');
    expect(gate).toBeLessThan(wormhole * 0.75);
  });

  it('with onlyIds moves just those systems', () => {
    const { movable } = geographicLayout(systems, connections, ['a1', 'a2', 'a3']);
    expect(movable.map((p) => p.id).sort()).toEqual(['a1', 'a2', 'a3']);
  });
});

describe('runLayout', () => {
  it('gives the same answer as laying out directly', async () => {
    const direct = geographicLayout(systems, connections, null);
    const run = await runLayout('m1', null, { kind: 'geographic', systems, connections, onlyIds: null });
    expect(run.movable).toEqual(direct.movable);
  });

  it('refuses a second layout of the same map while one is under way', async () => {
    const job = { kind: 'geographic' as const, systems, connections, onlyIds: null };
    // All asked for before any finishes.
    const first = runLayout('a2b3', 'u1', job);
    const sameMapOtherCase = runLayout('A2B3', null, job);
    const samePilotOtherMap = runLayout('other', 'u1', job);
    await expect(sameMapOtherCase).rejects.toBeInstanceOf(LayoutBusyError);
    await expect(samePilotOtherMap).rejects.toBeInstanceOf(LayoutBusyError);
    await first;
    await expect(runLayout('a2b3', 'u1', job)).resolves.toBeTruthy();
  });
});
