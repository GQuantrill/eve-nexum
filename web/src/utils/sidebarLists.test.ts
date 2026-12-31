import { describe, it, expect } from 'vitest';
import { hopsFrom, chainTodo, dyingNext } from './sidebarLists';

const link = (id: string, s: string, t: string, extra: Record<string, unknown> = {}) => ({
  id, sourceId: s, targetId: t, broken: false, type: 'X702', connectionType: 'standard' as const,
  massStatus: null, ...extra,
});
const sys = (id: string, systemClass = 'C3') => ({ id, name: id, alias: null, systemClass: systemClass as never });

describe('hopsFrom', () => {
  it('counts jumps and skips broken links', () => {
    const h = hopsFrom('a', [link('1', 'a', 'b'), link('2', 'b', 'c'), link('3', 'c', 'd', { broken: true })]);
    expect(Object.fromEntries(h)).toEqual({ a: 0, b: 1, c: 2 });
  });
  it('is empty without a start', () => {
    expect(hopsFrom(null, [link('1', 'a', 'b')]).size).toBe(0);
  });
});

describe('chainTodo', () => {
  const now = Date.parse('2026-12-31T12:00:00Z');
  const H = 3_600_000;
  it('lists what is left to do, nearest first', () => {
    const rows = chainTodo({
      systems: [sys('home'), sys('b'), sys('c'), sys('hs', 'HS'), sys('u', 'unknown')],
      links: [link('1', 'home', 'b'), link('2', 'b', 'c', { type: null }), link('3', 'c', 'hs')],
      missing: { c: ['D845'] },
      lastScan: { home: now - H, b: now - 13 * H, c: now - H },
      scan: { home: { total: 3, scanned: 3 }, c: { total: 4, scanned: 1 } },
      at: 'home',
      now,
    });
    expect(rows.map((r) => r.systemId)).toEqual(['b', 'c']);
    expect(rows[0]).toMatchObject({ stale: true, untyped: 1, hops: 1 });
    expect(rows[1]).toMatchObject({ statics: ['D845'], unscanned: 3, stale: false, hops: 2 });
  });
  it('never asks to rescan k-space, and leaves placeholders out', () => {
    const rows = chainTodo({
      systems: [sys('hs', 'HS'), sys('u', 'unknown')], links: [], missing: {}, lastScan: {}, scan: {}, at: null, now,
    });
    expect(rows).toEqual([]);
  });
});

describe('dyingNext', () => {
  it('sorts by closing time and counts the systems lost behind each hole', () => {
    const links = [
      link('1', 'home', 'b'), link('2', 'b', 'c'), link('3', 'c', 'd'),
      link('g', 'home', 'x', { connectionType: 'gate' }),
    ];
    const exp: Record<string, number | null> = { '1': 300, '2': 100, '3': null };
    const rows = dyingNext({ links, expiryOf: (id) => exp[id] ?? null, at: 'home', limit: 10 });
    expect(rows.map((r) => r.connId)).toEqual(['2', '1', '3']);
    expect(rows.find((r) => r.connId === '1')).toMatchObject({ near: 'home', far: 'b', lost: 3 });
    expect(rows.find((r) => r.connId === '3')).toMatchObject({ near: 'c', far: 'd', lost: 1 });
  });
  it('puts critical before reduced among holes of unknown life', () => {
    const rows = dyingNext({
      links: [link('1', 'a', 'b', { massStatus: 'destabilized' }), link('2', 'a', 'c', { massStatus: 'critical' })],
      expiryOf: () => null, at: null, limit: 5,
    });
    expect(rows.map((r) => r.connId)).toEqual(['2', '1']);
    expect(rows.every((r) => r.lost === 0)).toBe(true);
  });
});
