import { describe, it, expect } from 'vitest';
import { mapReach } from './useMapReach';

const H = 3_600_000;
const now = Date.parse('2027-01-10T12:00:00Z');
const minute = now / 60_000;
const types = { A16: { totalMass: 1e9, maxJumpMass: 3.75e8, massRegen: 0, lifetimeHours: 16, dest: 'C2', src: [] } } as never;
const sys = (id: string, systemClass: string) => ({ id, name: id, systemClass }) as never;
const hole = (id: string, a: string, b: string, createdHoursAgo: number, over: Record<string, unknown> = {}) => ({
  id, sourceId: a, targetId: b, connectionType: 'standard', size: 'large', type: 'A16', broken: false,
  createdAt: new Date(now - createdHoursAgo * H).toISOString(), lifetimeExpiresAt: null, eolAt: null, ...over,
}) as never;

const systems = [sys('home', 'C2'), sys('mid', 'C3'), sys('hs', 'HS'), sys('ls', 'LS')];
// home -> mid (found 2h ago, 14h left) -> hs (found 14h ago, 2h left); home -> ls (EOL marked 1h ago, 3h left)
const conns = [
  hole('a', 'home', 'mid', 2),
  hole('b', 'mid', 'hs', 14),
  hole('c', 'home', 'ls', 1, { eolAt: new Date(now - 1 * H).toISOString() }),
];
const base = { conns, systems, at: 'home', ship: 'any' as const, minute, types };

describe('mapReach: collapse forecast', () => {
  it('is off with no hull and no forecast', () => {
    expect(mapReach({ ...base, hours: 0 })).toBeNull();
  });
  it('in an hour nothing has gone', () => {
    const r = mapReach({ ...base, hours: 1 })!;
    expect(r.blocked.size).toBe(0);
    expect(r.lostExits).toEqual([]);
    expect(r.keptExits.sort()).toEqual(['hs', 'ls']);
  });
  it('in four hours the high-sec and EOL low-sec holes are gone', () => {
    const r = mapReach({ ...base, hours: 4 })!;
    expect([...r.blocked].sort()).toEqual(['b', 'c']);
    expect(r.lostExits.sort()).toEqual(['hs', 'ls']);
    expect(r.keptExits).toEqual([]);
    expect(r.reach!.has('mid')).toBe(true);
  });
  it('stargates never collapse', () => {
    const r = mapReach({ ...base, conns: [hole('g', 'home', 'hs', 100, { connectionType: 'gate' })], hours: 24 })!;
    expect(r.blocked.size).toBe(0);
  });
});
