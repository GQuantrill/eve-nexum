import { describe, it, expect } from 'vitest';
import { buildCycle, slotIndexAt, msToNextSlot, type CorpAd } from './adCycle';

const ad = (corpId: number): CorpAd => ({ corpId, name: `C${corpId}`, ticker: 'T', tagline: '' });
const shape = (ads: CorpAd[]) => buildCycle(ads).map((s) => (s.kind === 'ad' ? s.ad.corpId : 'H'));

describe('buildCycle', () => {
  it('shows how to advertise when nobody has', () => {
    expect(shape([])).toEqual(['H']);
  });
  it('puts how to advertise after every second advert and at the end', () => {
    expect(shape([ad(1)])).toEqual([1, 'H']);
    expect(shape([ad(1), ad(2)])).toEqual([1, 2, 'H']);
    expect(shape([ad(1), ad(2), ad(3)])).toEqual([1, 2, 'H', 3, 'H']);
    expect(shape([ad(1), ad(2), ad(3), ad(4)])).toEqual([1, 2, 'H', 3, 4, 'H']);
  });
  it('never has three adverts in a row, even across the wrap', () => {
    for (let n = 0; n < 12; n++) {
      const c = shape(Array.from({ length: n }, (_, i) => ad(i + 1)));
      const twice = [...c, ...c];
      let run = 0;
      for (const s of twice) { run = s === 'H' ? 0 : run + 1; expect(run).toBeLessThan(3); }
    }
  });
});

describe('slotIndexAt', () => {
  it('moves on once a minute and wraps', () => {
    expect(slotIndexAt(0, 60, 3)).toBe(0);
    expect(slotIndexAt(59_999, 60, 3)).toBe(0);
    expect(slotIndexAt(60_000, 60, 3)).toBe(1);
    expect(slotIndexAt(180_000, 60, 3)).toBe(0);
  });
  it('copes with an empty cycle', () => {
    expect(slotIndexAt(123, 60, 0)).toBe(0);
  });
  it('knows how long until the next slot', () => {
    expect(msToNextSlot(61_000, 60)).toBe(59_000);
  });
});
