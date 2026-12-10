import { describe, it, expect, afterEach } from 'vitest';
import { seasonAt, isSnowy, FESTIVE_SEEDS } from './seasonal';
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

describe('festive colours', () => {
  const root = document.documentElement;
  afterEach(() => { delete root.dataset.season; applyTheme('nexum'); });

  it('replace the default theme in season', () => {
    root.dataset.season = 'christmas';
    applyTheme('nexum');
    expect(root.dataset.theme).toBe('custom');
    expect(root.style.getPropertyValue('--th-highlight')).toBe(FESTIVE_SEEDS.highlight);
  });

  it("leave a theme the pilot chose alone, and are gone out of season", () => {
    root.dataset.season = 'christmas';
    applyTheme('amarr');
    expect(root.dataset.theme).toBe('amarr');
    delete root.dataset.season;
    applyTheme('nexum');
    expect(root.dataset.theme).toBeUndefined();
  });
});
