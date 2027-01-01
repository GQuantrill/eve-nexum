import { describe, it, expect } from 'vitest';
import { groupUsers, type GroupableUser } from './reportGroups';

const u = (over: Partial<GroupableUser>): GroupableUser => ({
  corpId: null, corpTicker: null, corpName: null,
  allianceId: null, allianceTicker: null, allianceName: null,
  lastActive: null, systemsAdded: 0, systemsDeleted: 0, sigTypeCounts: {}, activeInWindow: false,
  ...over,
});

const users = [
  u({ corpId: 1, corpTicker: 'AAA', corpName: 'Alpha', allianceId: 10, allianceTicker: 'XX', allianceName: 'Ex',
      lastActive: '2026-12-01T00:00:00Z', systemsAdded: 2, sigTypeCounts: { relic: 3, gas: 1 }, activeInWindow: true }),
  u({ corpId: 1, corpTicker: 'AAA', corpName: 'Alpha', allianceId: 10, allianceTicker: 'XX', allianceName: 'Ex',
      lastActive: '2026-12-20T00:00:00Z', systemsDeleted: 1 }),
  u({ corpId: 2, corpTicker: 'BBB', corpName: 'Beta', allianceId: 10, allianceTicker: 'XX', allianceName: 'Ex',
      activeInWindow: true }),
  u({ corpId: 3, corpTicker: 'CCC', corpName: 'Gamma' }),
  u({}),
];

describe('groupUsers', () => {
  it('folds users into corps, most users first, activity added up', () => {
    const { rows, without } = groupUsers(users, 'corp');
    expect(rows.map((r) => r.ticker)).toEqual(['AAA', 'BBB', 'CCC']);
    expect(rows[0]).toMatchObject({
      id: 1, name: 'Alpha', allianceTicker: 'XX', users: 2, active: 1,
      lastActive: '2026-12-20T00:00:00Z', systemsAdded: 2, systemsDeleted: 1, sigs: 4,
    });
    expect(without).toBe(1);
  });

  it('folds users into alliances and counts their corps', () => {
    const { rows, without } = groupUsers(users, 'alliance');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 10, ticker: 'XX', users: 3, corps: 2, active: 2, sigs: 4 });
    expect(without).toBe(2);
  });

  it('is empty for no users', () => {
    expect(groupUsers([], 'corp')).toEqual({ rows: [], without: 0 });
  });
});
