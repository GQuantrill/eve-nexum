import { describe, it, expect } from 'vitest';
import { siteLevelMix, levelPct } from './siteLevelMix';

describe('siteLevelMix', () => {
  it('counts named sites by level, per type and all together', () => {
    const mix = siteLevelMix([
      { type: 'relic', name: 'Crumbling Sansha Antiquated Outpost', space: 'other', count: 3 },
      { type: 'relic', name: 'Crumbling Guristas Crystal Quarry',   space: 'null',  count: 1 },
      { type: 'gas',   name: 'Duo Nebula',                          space: 'other', count: 4 },
      { type: 'gas',   name: 'Some Event Cloud',                    space: 'other', count: 2 },
    ]);
    expect(mix.relic.byLevel).toEqual([3, 1, 0, 0, 0]);
    expect(mix.gas).toEqual({ byLevel: [0, 0, 4, 0, 0], known: 4, unknown: 2 });
    expect(mix.all.byLevel).toEqual([3, 1, 4, 0, 0]);
    expect(mix.all.known).toBe(8);
    expect(mix.all.unknown).toBe(2);
    expect(mix.data.known).toBe(0);
  });

  it('uses where the site was: Sleeper sites have a level only in wormholes', () => {
    const wh = siteLevelMix([{ type: 'data', name: 'Unsecured Perimeter Amplifier', space: 'wh', count: 2 }]);
    expect(wh.data.byLevel[2]).toBe(2);
    const k = siteLevelMix([{ type: 'data', name: 'Unsecured Perimeter Amplifier', space: 'null', count: 2 }]);
    expect(k.data.unknown).toBe(2);
  });

  it('leaves other types out', () => {
    const mix = siteLevelMix([{ type: 'ore', name: 'Hidden Zeolite Deposit', space: 'other', count: 5 }]);
    expect(mix.all.known + mix.all.unknown).toBe(0);
  });

  it('gives shares of the known-level sites', () => {
    const mix = siteLevelMix([
      { type: 'gas', name: 'Duo Nebula', space: 'other', count: 1 },
      { type: 'gas', name: 'Rimy Nebula', space: 'other', count: 3 },
      { type: 'gas', name: 'Unheard Of', space: 'other', count: 9 },
    ]);
    expect(levelPct(mix.gas, 3)).toBe(25);
    expect(levelPct(mix.gas, 4)).toBe(75);
    expect(levelPct(mix.data, 1)).toBe(0);
  });
});
