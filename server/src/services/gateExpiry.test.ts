import { describe, it, expect, vi } from 'vitest';

vi.mock('../db.js', () => ({ db: { query: vi.fn(), connect: vi.fn() } }));

import { gateExpiryPlan, type ExpirySystem, type ExpiryConnection } from './gateExpiry.js';

const H = 3_600_000, NOW = 100 * H;
const sys = (id: string, o: Partial<ExpirySystem> = {}): ExpirySystem => ({ id, isHome: false, locked: false, keep: false, ...o });
const link = (id: string, a: string, b: string, type = 'gate', ageH = 10): ExpiryConnection =>
  ({ id, sourceId: a, targetId: b, type, lastUsed: NOW - ageH * H });

// home -wh- a -gate- b -gate- c -gate- d
const chain = () => ({
  systems: [sys('home', { isHome: true }), sys('a'), sys('b'), sys('c'), sys('d')],
  conns: [link('h-a', 'home', 'a', 'standard'), link('a-b', 'a', 'b'), link('b-c', 'b', 'c'), link('c-d', 'c', 'd')],
});

describe('gate links far from home expire', () => {
  it('takes gate links whose nearer end is N or more hops out, and the systems left with nothing', () => {
    const { systems, conns } = chain();
    const plan = gateExpiryPlan(systems, conns, 2, 4, NOW);
    expect(plan.connIds.sort()).toEqual(['b-c', 'c-d']);
    expect(plan.systemIds.sort()).toEqual(['c', 'd']); // b still has a-b
  });

  it('keeps links used recently', () => {
    const { systems, conns } = chain();
    conns[3] = link('c-d', 'c', 'd', 'gate', 1);
    expect(gateExpiryPlan(systems, conns, 2, 4, NOW).connIds).toEqual(['b-c']);
  });

  it('never takes wormholes, or home, locked or kept systems', () => {
    const systems = [sys('home', { isHome: true }), sys('a'), sys('b', { locked: true }), sys('c', { keep: true }), sys('w')];
    const conns = [link('h-a', 'home', 'a', 'standard'), link('a-b', 'a', 'b'), link('a-c', 'a', 'c'), link('a-w', 'a', 'w', 'standard')];
    const plan = gateExpiryPlan(systems, conns, 1, 4, NOW);
    expect(plan.connIds.sort()).toEqual(['a-b', 'a-c']);
    expect(plan.systemIds).toEqual([]);
  });

  it('treats a gate trail cut off from home as far away', () => {
    const systems = [sys('home', { isHome: true }), sys('x'), sys('y')];
    const plan = gateExpiryPlan(systems, [link('x-y', 'x', 'y')], 5, 4, NOW);
    expect(plan.connIds).toEqual(['x-y']);
    expect(plan.systemIds.sort()).toEqual(['x', 'y']);
  });

  it('does nothing on a map with no home', () => {
    const { systems, conns } = chain();
    systems[0] = sys('home');
    expect(gateExpiryPlan(systems, conns, 1, 1, NOW)).toEqual({ connIds: [], systemIds: [] });
  });
});
