import { describe, it, expect } from 'vitest';
import { parseCustomThemes, resolveTheme, normaliseTheme, luminance, MAX_BG_LUMINANCE, MAX_CUSTOM_THEMES, parseEveTheme, formatEveTheme } from './themes';

const seeds = { primary: '#112233', highlight: '#445566', bg: '#000000', accent: '#ff8800' };

describe('custom themes', () => {
  it('keeps only well-formed themes, once each, up to the cap', () => {
    const list = parseCustomThemes([
      { id: 'a', name: 'Mine', seeds },
      { id: 'a', name: 'Dupe', seeds },
      { id: 'BAD ID', name: 'x', seeds },
      { id: 'b', name: 'Bad colour', seeds: { ...seeds, bg: 'red' } },
      { id: 'c', name: 42, seeds },
      'junk',
    ]);
    expect(list.map((t) => t.id)).toEqual(['a', 'c']);
    expect(list[1].name).toBe('');
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: '', seeds }));
    expect(parseCustomThemes(many)).toHaveLength(MAX_CUSTOM_THEMES);
    expect(parseCustomThemes(null)).toEqual([]);
  });

  it('resolves a preset, a custom theme, or falls back to the default', () => {
    const customs = parseCustomThemes([{ id: 'a', name: 'Mine', seeds }]);
    expect(resolveTheme('amarr', customs)).toEqual({ kind: 'preset', id: 'amarr' });
    expect(resolveTheme('custom:a', customs)).toMatchObject({ kind: 'custom', theme: { id: 'a' } });
    expect(normaliseTheme('custom:gone', customs)).toBe('nexum');
    expect(normaliseTheme('nonsense', customs)).toBe('nexum');
  });

  it('only lets a dark background through', () => {
    expect(luminance('#0a0e1a')).toBeLessThan(MAX_BG_LUMINANCE);
    expect(luminance('#808080')).toBeGreaterThan(MAX_BG_LUMINANCE);
  });
});

describe('EVE theme colours', () => {
  it('reads a theme copied in EVE, in seed order', () => {
    expect(parseEveTheme('#FFE500,#FFFC00,#00000A,#804719')).toEqual(
      { primary: '#ffe500', highlight: '#fffc00', bg: '#00000a', accent: '#804719' });
    // Spaces, no '#', a stray newline.
    expect(parseEveTheme(' ffe500, FFFC00 #00000A\n804719 ')).toEqual(
      { primary: '#ffe500', highlight: '#fffc00', bg: '#00000a', accent: '#804719' });
  });

  it('turns down anything else', () => {
    expect(parseEveTheme('')).toBeNull();
    expect(parseEveTheme('#FFE500,#FFFC00,#00000A')).toBeNull();
    expect(parseEveTheme('#FFE500,#FFFC00,#00000A,#804719,#000000')).toBeNull();
    expect(parseEveTheme('#FFE500,#FFFC00,#00000A,#80471')).toBeNull();
    expect(parseEveTheme('red,green,blue,black')).toBeNull();
  });

  it('copies out the same way it reads in', () => {
    expect(formatEveTheme(seeds)).toBe('#112233,#445566,#000000,#FF8800');
    expect(parseEveTheme(formatEveTheme(seeds))).toEqual(seeds);
  });
});
