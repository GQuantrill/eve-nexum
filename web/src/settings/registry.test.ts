import { describe, it, expect } from 'vitest';
import { SETTINGS, ME_CATEGORIES, MAP_CATEGORIES } from './registry';

describe('settings registry', () => {
  it('has unique ids per scope', () => {
    for (const scope of ['me', 'map'] as const) {
      const ids = SETTINGS.filter((s) => s.scope === scope).map((s) => s.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
  it('puts every setting in a known category for its scope', () => {
    for (const s of SETTINGS) {
      const cats: string[] = s.scope === 'me' ? ME_CATEGORIES : MAP_CATEGORIES;
      expect(cats).toContain(s.category);
      expect(typeof s.Component).toBe('function');
    }
  });
});
