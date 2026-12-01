import { describe, it, expect } from 'vitest';
import { siteLevel, levelSpace, siteKey, levelVariesBySpace } from './siteLevel';

describe('siteLevel', () => {
  it('reads the level whatever the faction', () => {
    expect(siteLevel('Ruined Sansha Temple Site')).toBe(2);
    expect(siteLevel('Ruined Guristas Temple Site')).toBe(2);
    expect(siteLevel('Crumbling Blood Raider Crystal Quarry')).toBe(2);
    expect(siteLevel('Local Serpentis Backup Server')).toBe(4);
    expect(siteLevel('Superior Sleeper Cache')).toBe(5);
  });

  it('puts every AEGIS site at level 3', () => {
    expect(siteLevel('AEGIS Secure Transfer Facility')).toBe(3);
    expect(siteLevel('Aegis Capital Ship Security Facility', 'null')).toBe(3);
    expect(siteLevel('AEGIS Secure Capital Construction Forges', 'wh')).toBe(3);
  });

  it('uses the space for the two kinds that differ', () => {
    expect(siteLevel('Ruined Sansha Crystal Quarry', 'null')).toBe(4);
    expect(siteLevel('Ruined Guristas Crystal Quarry', 'wh')).toBe(3);
    expect(siteLevel('Central Angel Data Mining Site', 'null')).toBe(4);
    expect(siteLevel('Central Angel Data Mining Site', 'wh')).toBe(3);
    // Without knowing the space, no guess.
    expect(siteLevel('Ruined Sansha Crystal Quarry')).toBeNull();
    expect(levelVariesBySpace('Ruined Sansha Crystal Quarry')).toBe(true);
    expect(levelVariesBySpace('Ruined Sansha Temple Site')).toBe(false);
  });

  it('copes with pasted names', () => {
    expect(siteLevel('  detected  CENTRAL guristas   survey site ')).toBe(1);
    expect(siteKey('Ruined Blood Raiders Monument Site')).toBe('ruined monument site');
  });

  it('has no level for sites not on the list', () => {
    expect(siteLevel('Forgotten Perimeter Coronation Platform')).toBeNull();
    expect(siteLevel('Regional Sansha Data Mining Site')).toBeNull();
    expect(siteLevel('')).toBeNull();
    expect(siteLevel(null)).toBeNull();
  });
});

describe('levelSpace', () => {
  it('maps system classes', () => {
    expect(levelSpace('NS')).toBe('null');
    expect(levelSpace('C3')).toBe('wh');
    expect(levelSpace('C13')).toBe('wh');
    expect(levelSpace('Thera')).toBe('wh');
    expect(levelSpace('HS')).toBe('other');
    expect(levelSpace('Pochven')).toBe('other');
    expect(levelSpace(undefined)).toBe('other');
  });
});
