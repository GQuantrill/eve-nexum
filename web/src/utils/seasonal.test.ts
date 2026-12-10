import { describe, it, expect, afterEach } from 'vitest';
import { seasonAt, isSnowy, snowShape, seasonalDefault, FESTIVE_SEEDS } from './seasonal';
import { applyTheme } from './themes';

describe('seasonAt', () => {
  it('is Christmas from 1 December to 6 January', () => {
    expect(seasonAt(new Date(2026, 10, 30))).toBeNull();
    expect(seasonAt(new Date(2026, 11, 1))).toBe('christmas');
    expect(seasonAt(new Date(2026, 11, 25))).toBe('christmas');
    expect(seasonAt(new Date(2027, 0, 6, 23, 59))).toBe('christmas');
    expect(seasonAt(new Date(2027, 0, 7))).toBeNull();
    expect(seasonAt(new Date(2027, 6, 1))).toBeNull();
  });
});

describe('isSnowy', () => {
  it('picks about a third of systems, the same ones every time', () => {
    const ids = Array.from({ length: 3000 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const snowy = ids.filter(isSnowy).length;
    expect(snowy).toBeGreaterThan(800);
    expect(snowy).toBeLessThan(1200);
    expect(ids.map(isSnowy)).toEqual(ids.map(isSnowy));
  });
});

describe('snowShape', () => {
  const ids = Array.from({ length: 400 }, (_, i) => `sys-${i}`);
  const shapes = ids.map(snowShape);

  it('is the same for a system every time', () => {
    expect(ids.map(snowShape)).toEqual(shapes);
  });

  it('varies: thickness, lumps, and snow down one side, both or neither', () => {
    expect(new Set(shapes.map((s) => s.depth)).size).toBeGreaterThan(4);
    expect(shapes.every((s) => s.depth >= 5 && s.depth <= 10)).toBe(true);
    expect(shapes.every((s) => s.lump1 < s.lump2)).toBe(true);
    const kinds = new Set(shapes.map((s) => `${s.left > 0}${s.right > 0}`));
    expect(kinds).toEqual(new Set(['falsefalse', 'truefalse', 'falsetrue', 'truetrue']));
    expect(shapes.every((s) => s.left === 0 || (s.left >= 14 && s.left <= 44))).toBe(true);
  });
});

describe('seasonalDefault', () => {
  it('starts on for the default colours, off for a theme the pilot picked', () => {
    expect(seasonalDefault(undefined)).toBe(true);
    expect(seasonalDefault('nexum')).toBe(true);
    expect(seasonalDefault('amarr')).toBe(false);
    expect(seasonalDefault('custom:abc123')).toBe(false);
  });
});

describe('festive colours', () => {
  const root = document.documentElement;
  afterEach(() => { delete root.dataset.season; applyTheme('nexum'); });

  it('in season, take the place of any theme, with green toolbars and menus', () => {
    root.dataset.season = 'christmas';
    for (const theme of ['nexum', 'amarr']) {
      applyTheme(theme);
      expect(root.dataset.theme).toBe('custom');
      expect(root.style.getPropertyValue('--th-highlight')).toBe(FESTIVE_SEEDS.highlight);
      expect(root.dataset.festive).toBe('');
    }
  });

  it('are gone out of season (or with it off), the chosen theme back', () => {
    root.dataset.season = 'christmas';
    applyTheme('amarr');
    delete root.dataset.season;
    applyTheme('amarr');
    expect(root.dataset.theme).toBe('amarr');
    expect(root.dataset.festive).toBeUndefined();
    applyTheme('nexum');
    expect(root.dataset.theme).toBeUndefined();
  });
});
