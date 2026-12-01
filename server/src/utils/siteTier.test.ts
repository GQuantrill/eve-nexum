import { describe, it, expect } from 'vitest';
import { siteTier, groupSiteTiers } from './siteTier.js';

describe('siteTier', () => {
  it('drops the faction so the same site from any faction matches', () => {
    expect(siteTier('Ruined Sansha Crystal Quarry')?.label).toBe('Ruined Crystal Quarry');
    expect(siteTier('Ruined Guristas Crystal Quarry')?.label).toBe('Ruined Crystal Quarry');
    expect(siteTier('Ruined Blood Raider Crystal Quarry')?.label).toBe('Ruined Crystal Quarry');
    expect(siteTier('Central Serpentis Survey Site')?.label).toBe('Central Survey Site');
    expect(siteTier('Angel Haven')?.label).toBe('Haven');
    expect(siteTier('Superior Blood Raider Covert Research Facility')?.label).toBe('Superior Covert Research Facility');
  });

  it('evens out case, spacing and a leading Detected', () => {
    expect(siteTier('  detected   central  SANSHA survey site ')?.key).toBe('central survey site');
  });

  it('leaves names without a faction alone', () => {
    expect(siteTier('Forgotten Perimeter Coronation Platform')?.label).toBe('Forgotten Perimeter Coronation Platform');
    expect(siteTier('Cheetah Nebula')?.label).toBe('Cheetah Nebula');
    // "Drone" alone isn't a faction: the two rogue drone cache names stay apart.
    expect(siteTier('Fabricated Drone Cache')?.label).toBe('Fabricated Drone Cache');
  });

  it('is null for a blank name', () => {
    expect(siteTier('   ')).toBeNull();
    expect(siteTier(null)).toBeNull();
  });
});

describe('groupSiteTiers', () => {
  it('adds up the factions of one tier, biggest first, blanks included', () => {
    expect(groupSiteTiers([
      { name: 'Ruined Sansha Crystal Quarry', cnt: 2, space: 'wh' },
      { name: 'Ruined Guristas Crystal Quarry', cnt: 3, space: 'null' },
      { name: 'Ruined Angel Monument Site', cnt: 1 },
      { name: '', cnt: 4 },
    ], '(no name)')).toEqual([
      { tier: 'Ruined Crystal Quarry', count: 5, bySpace: { wh: 2, null: 3, other: 0 } },
      { tier: '(no name)', count: 4, bySpace: { wh: 0, null: 0, other: 4 } },
      { tier: 'Ruined Monument Site', count: 1, bySpace: { wh: 0, null: 0, other: 1 } },
    ]);
  });
});
