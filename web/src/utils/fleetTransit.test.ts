import { describe, it, expect } from 'vitest';
import { holeMass, hopVerdict, fleetLoad, planTransit, type HoleSpec } from './fleetTransit';

const M = 1_000_000;
// A C5-ish hole: 3,000M total, 375M per jump.
const specs: Record<string, HoleSpec> = { H900: { totalMass: 3000 * M, maxJumpMass: 375 * M }, S100: { totalMass: 1000 * M, maxJumpMass: 62 * M } };
const specOf = (c: string) => specs[c];
const hole = (over: Record<string, unknown> = {}) => ({
  connectionType: 'standard', size: 'large', type: 'H900', massStatus: null, massUsed: 0, broken: false, ...over,
}) as never;

describe('holeMass', () => {
  it('a fresh hole has at least half of its lowest real total left', () => {
    const h = holeMass(hole(), specOf);
    expect(h.perJump).toBe(375 * M);
    expect(h.left!.lo).toBeCloseTo(0.5 * 2700 * M);
    expect(h.left!.hi).toBeCloseTo(3300 * M);
  });
  it('mass logged through lowers what is left', () => {
    const h = holeMass(hole({ massUsed: 2000 * M }), specOf);
    expect(h.left!.hi).toBeCloseTo(1300 * M);
    // At worst the real total was 2.7B: 700M left, whatever the state said.
    expect(h.left!.lo).toBeCloseTo(700 * M);
  });
  it('a critical hole has under a tenth left', () => {
    const h = holeMass(hole({ massStatus: 'critical' }), specOf);
    expect(h.left!.lo).toBe(0);
    expect(h.left!.hi).toBeCloseTo(330 * M);
  });
  it('a K162 goes by the size shown, with no mass known', () => {
    const h = holeMass(hole({ type: 'K162', size: 'medium' }), specOf);
    expect(h.perJump).toBe(62 * M);
    expect(h.left).toBeNull();
  });
});

describe('hopVerdict', () => {
  const ship = (kg: number, count = 1) => ({ id: String(kg), name: 'x', kg, count });
  it('a ship too heavy for the hole stops the fleet', () => {
    expect(hopVerdict(hole(), fleetLoad([ship(400 * M)], false), specOf).verdict).toBe('tooBig');
  });
  it('a fleet well within the mass left goes', () => {
    expect(hopVerdict(hole(), fleetLoad([ship(100 * M, 5)], false), specOf).verdict).toBe('ok');
  });
  it('a round trip counts the fleet twice', () => {
    const load = fleetLoad([ship(200 * M, 4)], true);
    expect(load.total).toBe(1600 * M);
    expect(hopVerdict(hole(), load, specOf).verdict).toBe('risky');
  });
  it('more than can be left is a no', () => {
    expect(hopVerdict(hole({ massStatus: 'destabilized' }), fleetLoad([ship(300 * M, 6)], false), specOf).verdict).toBe('no');
  });
  it('gates take any fleet; collapsed holes none', () => {
    expect(hopVerdict(hole({ connectionType: 'gate' }), fleetLoad([ship(2000 * M)], false), specOf).verdict).toBe('gate');
    expect(hopVerdict(hole({ broken: true }), fleetLoad([ship(1 * M)], false), specOf).verdict).toBe('tooBig');
  });
});

describe('planTransit', () => {
  const link = (id: string, a: string, b: string, over: Record<string, unknown> = {}) => ({ id, sourceId: a, targetId: b, ...(hole(over) as object) }) as never;
  const load = fleetLoad([{ id: 'bs', name: 'Battleship', kg: 100 * M, count: 10 }], false);
  it('takes the short way when it holds', () => {
    const t = planTransit([link('ab', 'a', 'b'), link('bc', 'b', 'c')], 'a', 'c', load, specOf)!;
    expect(t.hops.map((h) => h.connectionId)).toEqual(['ab', 'bc']);
    expect(t.verdict).toBe('ok');
  });
  it('goes round a hole the fleet would overload', () => {
    const t = planTransit([
      link('ac', 'a', 'c', { massStatus: 'critical' }),
      link('ab', 'a', 'b'), link('bc', 'b', 'c'),
    ], 'a', 'c', load, specOf)!;
    expect(t.hops.map((h) => h.connectionId)).toEqual(['ab', 'bc']);
  });
  it('goes round a hole a ship is too big for, or says there is no way', () => {
    expect(planTransit([link('ac', 'a', 'c', { type: 'S100' })], 'a', 'c', load, specOf)).toBeNull();
  });
});
