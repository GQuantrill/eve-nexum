import { describe, it, expect } from 'vitest';
import { scanAge, shortAge, lastScanIndex } from './scanAge';

const H = 3_600_000;
const now = Date.parse('2027-01-10T12:00:00Z');

describe('scanAge', () => {
  it('buckets by age', () => {
    expect(scanAge(undefined, now)).toBe('never');
    expect(scanAge(now - 30 * 60_000, now)).toBe('fresh');
    expect(scanAge(now - 5 * H, now)).toBe('recent');
    expect(scanAge(now - 13 * H, now)).toBe('old');
  });
  it('short text', () => {
    expect(shortAge(now - 5 * 60_000, now)).toBe('5m');
    expect(shortAge(now - 3 * H, now)).toBe('3h');
    expect(shortAge(now - 72 * H, now)).toBe('3d');
  });
  it('takes the newest row per system', () => {
    const idx = lastScanIndex([
      { systemId: 'a', updatedAt: '2027-01-10T10:00:00Z' },
      { systemId: 'a', updatedAt: '2027-01-10T11:00:00Z' },
      { systemId: 'b', updatedAt: '2027-01-09T11:00:00Z' },
      { systemId: 'c', updatedAt: null },
    ]);
    expect(idx).toEqual({ a: Date.parse('2027-01-10T11:00:00Z'), b: Date.parse('2027-01-09T11:00:00Z') });
  });
});
