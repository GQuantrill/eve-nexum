import { describe, it, expect } from 'vitest';
import { sanitizeRollPlan } from './rollPlan.js';

const ship = { id: 'a', name: 'BS 1', coldKg: 100e6, hotKg: 200e6 };
const pass = { id: 'p1', shipId: 'a', hot: false, out: true, kg: 100e6, at: '2026-12-27T10:00:00Z', usedAfter: 100e6 };

describe('sanitizeRollPlan', () => {
  it('keeps a good plan, in a clean copy', () => {
    const r = sanitizeRollPlan({ ships: [{ ...ship, extra: 'x' }], passes: [pass], obs: [{ used: 100e6, state: 'fresh', at: pass.at }], rev: 3 });
    expect(r).toEqual({
      ships: [ship],
      passes: [{ ...pass, at: '2026-12-27T10:00:00.000Z' }],
      obs: [{ used: 100e6, state: 'fresh', at: '2026-12-27T10:00:00.000Z' }],
      rev: 3,
    });
  });
  it('clears with null or an empty plan', () => {
    expect(sanitizeRollPlan(null)).toBeNull();
    expect(sanitizeRollPlan({ ships: [], passes: [], obs: [] })).toBeNull();
  });
  it('keeps an emptied plan that has been saved, so its save count goes on', () => {
    expect(sanitizeRollPlan({ ships: [], passes: [], obs: [], rev: 4 })).toEqual({ ships: [], passes: [], obs: [], rev: 4 });
    expect(sanitizeRollPlan({ ships: [ship], rev: -1 })?.rev).toBe(0);
    expect(sanitizeRollPlan({ ships: [ship], rev: 1.5 })?.rev).toBe(0);
  });
  it('refuses what is not a plan, or too much of one', () => {
    expect(() => sanitizeRollPlan('x')).toThrow();
    expect(() => sanitizeRollPlan([])).toThrow();
    expect(() => sanitizeRollPlan({ ships: 'no' })).toThrow();
    expect(() => sanitizeRollPlan({ ships: Array.from({ length: 13 }, (_, i) => ({ ...ship, id: `s${i}` })) })).toThrow();
  });
  it('drops ships lighter than any real hull', () => {
    const r = sanitizeRollPlan({ ships: [ship, { ...ship, id: 'tiny', coldKg: 1, hotKg: 1 }, { ...ship, id: 'b', hotKg: 99_999 }], rev: 1 });
    expect(r?.ships.map((s) => s.id)).toEqual(['a']);
  });
  it("keeps the calculator's roller passes with their heat and direction", () => {
    const r = sanitizeRollPlan({ ships: [], passes: [{ id: 'c1', shipId: '', other: 'Battleship', roller: true, by: 90000001, hot: true, out: true, kg: 2e8, at: pass.at, usedAfter: 2e8 }] });
    expect(r?.passes).toEqual([{ id: 'c1', shipId: '', other: 'Battleship', roller: true, by: 90000001, hot: true, out: true, kg: 2e8, at: '2026-12-27T10:00:00.000Z', usedAfter: 2e8 }]);
  });

  it('keeps other traffic as a pass with no ship', () => {
    const r = sanitizeRollPlan({ ships: [ship], passes: [{ id: 'o1', shipId: 'zz', other: 'Frigate', hot: true, out: true, kg: 1.5e6, at: pass.at, usedAfter: 1.5e6 }] });
    expect(r?.passes).toEqual([{ id: 'o1', shipId: '', other: 'Frigate', hot: false, out: false, kg: 1.5e6, at: '2026-12-27T10:00:00.000Z', usedAfter: 1.5e6 }]);
  });
  it('drops bad entries: unknown ships, bad numbers, bad states, long names', () => {
    const r = sanitizeRollPlan({
      ships: [ship, { ...ship, id: 'b', coldKg: -1 }, { ...ship, id: 'c', name: 'x'.repeat(41) }, { ...ship }],
      passes: [pass, { ...pass, id: 'p2', shipId: 'zz' }, { ...pass, id: 'p3', at: 'never' }],
      obs: [{ used: 1, state: 'boom', at: pass.at }, { used: Infinity, state: 'crit', at: pass.at }],
    });
    expect(r?.ships.map((s) => s.id)).toEqual(['a']);
    expect(r?.passes.map((p) => p.id)).toEqual(['p1']);
    expect(r?.obs).toEqual([]);
  });
});
