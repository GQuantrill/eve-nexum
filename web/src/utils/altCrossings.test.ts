import { describe, it, expect } from 'vitest';
import { altCrossings, anyAltMoved, type AltSpot } from './altCrossings';

const spots = (...l: Array<[number, number, boolean?]>) =>
  new Map<number, AltSpot>(l.map(([charId, eveSystemId, online = true]) => [charId, { charId, eveSystemId, online }]));
const systems = [{ id: 'a', eveSystemId: 100 }, { id: 'b', eveSystemId: 200 }, { id: 'c', eveSystemId: 300 }];
const conns = [
  { id: 'ab', sourceId: 'a', targetId: 'b', connectionType: 'standard' as const },
  { id: 'bc', sourceId: 'b', targetId: 'c', connectionType: 'gate' as const },
];

describe('altCrossings', () => {
  it('finds an alt that moved through a mapped hole, either way', () => {
    expect(altCrossings(spots([7, 100]), spots([7, 200]), systems, conns, null))
      .toEqual([{ charId: 7, connId: 'ab', fromMapSystemId: 'a', toMapSystemId: 'b' }]);
    expect(altCrossings(spots([7, 200]), spots([7, 100]), systems, conns, null)[0].fromMapSystemId).toBe('b');
  });
  it('ignores gates, unlinked systems, off-map systems and offline reads', () => {
    expect(altCrossings(spots([7, 200]), spots([7, 300]), systems, conns, null)).toEqual([]);
    expect(altCrossings(spots([7, 100]), spots([7, 300]), systems, conns, null)).toEqual([]);
    expect(altCrossings(spots([7, 100]), spots([7, 999]), systems, conns, null)).toEqual([]);
    expect(altCrossings(spots([7, 100, false]), spots([7, 200]), systems, conns, null)).toEqual([]);
    expect(altCrossings(new Map(), spots([7, 200]), systems, conns, null)).toEqual([]);
  });
  it('leaves out the character this tab already tracks', () => {
    expect(altCrossings(spots([7, 100]), spots([7, 200]), systems, conns, 7)).toEqual([]);
  });
});

describe('anyAltMoved', () => {
  it('is true only for an online character in a new system', () => {
    expect(anyAltMoved(spots([7, 100]), spots([7, 300]))).toBe(true);
    expect(anyAltMoved(spots([7, 100]), spots([7, 100]))).toBe(false);
    expect(anyAltMoved(spots([7, 100]), spots([7, 300, false]))).toBe(false);
  });
});
