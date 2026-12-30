import { describe, it, expect } from 'vitest';
import { isNewPilot } from './layout';

const now = Date.parse('2027-01-10T00:00:00Z');

describe('isNewPilot', () => {
  it('an account from the last few days that has not taken the tour', () => {
    expect(isNewPilot('2027-01-08T00:00:00Z', false, now)).toBe(true);
  });
  it('anyone else knew the classic layout', () => {
    expect(isNewPilot('2026-06-01T00:00:00Z', false, now)).toBe(false);
    expect(isNewPilot('2027-01-08T00:00:00Z', true, now)).toBe(false);
    expect(isNewPilot(null, false, now)).toBe(false);
    expect(isNewPilot('nonsense', false, now)).toBe(false);
  });
});
