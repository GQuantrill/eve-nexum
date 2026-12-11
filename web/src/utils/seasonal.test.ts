import { describe, it, expect, afterEach } from 'vitest';
import { seasonAt, isSnowy, snowShape, seasonalDefault, FESTIVE_SEEDS, SPOOKY_SEEDS, isWebbed, webShape } from './seasonal';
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

  it('is Halloween from 24 October to 1 November', () => {
    expect(seasonAt(new Date(2026, 9, 23, 23, 59))).toBeNull();
    expect(seasonAt(new Date(2026, 9, 24))).toBe('halloween');
    expect(seasonAt(new Date(2026, 9, 31))).toBe('halloween');
    expect(seasonAt(new Date(2026, 10, 1, 23, 59))).toBe('halloween');
    expect(seasonAt(new Date(2026, 10, 2))).toBeNull();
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

  it('hangs up to four icicles from most caps, spread out, none on the rest', () => {
    const counts = new Set(shapes.map((s) => s.icicles.length));
    expect(counts).toEqual(new Set([0, 1, 2, 3, 4]));
    const none = shapes.filter((s) => s.icicles.length === 0).length;
    expect(none).toBeGreaterThan(100);
    expect(none).toBeLessThan(220);
    for (const s of shapes) {
      for (const ic of s.icicles) {
        expect(ic.at).toBeGreaterThanOrEqual(8);
        expect(ic.at).toBeLessThanOrEqual(92);
        expect(ic.len).toBeGreaterThanOrEqual(7);
        expect(ic.len).toBeLessThanOrEqual(16);
      }
      const at = s.icicles.map((ic) => ic.at);
      expect(at).toEqual([...at].sort((a, b) => a - b));
    }
  });
});

describe('cobwebs', () => {
  const ids = Array.from({ length: 3000 }, (_, i) => `sys-${i}`);

  it('hang on about a third of systems, not just the snowy ones', () => {
    const webbed = ids.filter(isWebbed);
    expect(webbed.length).toBeGreaterThan(800);
    expect(webbed.length).toBeLessThan(1200);
    const both = webbed.filter(isSnowy).length;
    expect(both).toBeLessThan(webbed.length * 0.5);
  });

  it('vary in corner and size, some with a spider, the same every time', () => {
    const shapes = ids.map(webShape);
    expect(ids.map(webShape)).toEqual(shapes);
    expect(new Set(shapes.map((w) => w.corner))).toEqual(new Set(['left', 'right']));
    expect(shapes.every((w) => w.size >= 18 && w.size <= 32)).toBe(true);
    const spiders = shapes.filter((w) => w.spider).length;
    expect(spiders).toBeGreaterThan(700);
    expect(spiders).toBeLessThan(1400);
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
      expect(root.dataset.festive).toBe('christmas');
    }
  });

  it('at Halloween, are spooky instead', () => {
    root.dataset.season = 'halloween';
    applyTheme('amarr');
    expect(root.style.getPropertyValue('--th-highlight')).toBe(SPOOKY_SEEDS.highlight);
    expect(root.dataset.festive).toBe('halloween');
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
