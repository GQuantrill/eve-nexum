import { describe, it, expect } from 'vitest';
import { defaultLayoutFor } from './layout';

const now = Date.parse('2027-01-10T00:00:00Z');

describe('defaultLayoutFor', () => {
  it('gives a new pilot the new layout', () => {
    expect(defaultLayoutFor('2027-01-08T00:00:00Z', false, now)).toBe('new');
  });
  it('keeps everyone else on classic', () => {
    expect(defaultLayoutFor('2026-06-01T00:00:00Z', false, now)).toBe('classic');
    expect(defaultLayoutFor('2027-01-08T00:00:00Z', true, now)).toBe('classic');
    expect(defaultLayoutFor(null, false, now)).toBe('classic');
    expect(defaultLayoutFor('nonsense', false, now)).toBe('classic');
  });
});
