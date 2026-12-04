import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/client', () => ({ api: vi.fn().mockResolvedValue({}), apiUrl: (p: string) => p }));

import { readUserSetting, writeUserSetting } from '../hooks/useUserSetting';
import { encodeLook, decodeLook, lookChanges, applyLook, currentLook, type Look } from './appearanceCode';
import { THEME_KEY, CUSTOM_THEMES_KEY, MAX_CUSTOM_THEMES, parseCustomThemes } from './themes';
import { HOME_SHAPE_KEY } from './mapMarkers';

const seeds = { primary: '#ffe500', highlight: '#fffc00', bg: '#00000a', accent: '#804719' };
const full: Look = {
  theme: { name: 'SOE', seeds }, intensity: 120, fontSize: 1.1, density: 'compact', colorVision: 'off',
  homeColor: '#112233', homeShape: 'shield', hereColor: '#445566', herePulse: 'subtle', mapBgColor: '',
  gridColor: '#223344', bgChoice: 'none', bgFit: 'tile', bgDim: 40,
};

beforeEach(() => {
  writeUserSetting(THEME_KEY, 'nexum');
  writeUserSetting(CUSTOM_THEMES_KEY, []);
});

describe('appearance codes', () => {
  it('round-trips every field', () => {
    const code = encodeLook(full);
    expect(code.startsWith('nexum-look:')).toBe(true);
    expect(decodeLook(code)).toEqual(full);
    expect(decodeLook(encodeLook({ theme: { preset: 'amarr' } }))).toEqual({ theme: { preset: 'amarr' } });
  });

  it('keeps a non-ASCII theme name', () => {
    const look = decodeLook(encodeLook({ theme: { name: 'Тема ★', seeds } }));
    expect(look?.theme).toEqual({ name: 'Тема ★', seeds });
  });

  it('reads four EVE theme colours as a theme alone', () => {
    expect(decodeLook('#FFE500,#FFFC00,#00000A,#804719')).toEqual({ theme: { name: '', seeds } });
  });

  it('drops anything malformed rather than applying it', () => {
    const raw = { v: 1, th: 'nope', ti: 999, fs: 9, de: 'huge', cv: 'x', hc: 'red', hs: 'circle', rc: '#12345',
      rp: 'max', bc: 'url(x)', gc: 'javascript:', bg: '../../etc', bf: 'stretch', bd: -5 };
    const code = 'nexum-look:' + btoa(JSON.stringify(raw));
    expect(decodeLook(code)).toBeNull();
    const mixed = 'nexum-look:' + btoa(JSON.stringify({ ...raw, hs: 'hexagon' }));
    expect(decodeLook(mixed)).toEqual({ homeShape: 'hexagon' });
    expect(decodeLook('nexum-look:!!!not base64')).toBeNull();
    expect(decodeLook('nexum-look:' + btoa('[1,2]'))).toBeNull();
    expect(decodeLook('hello')).toBeNull();
    expect(decodeLook('nexum-look:' + 'A'.repeat(5000))).toBeNull();
  });

  it('lists only what would change', () => {
    const now = currentLook();
    expect(lookChanges(now, now)).toEqual([]);
    expect(lookChanges({ ...now, homeShape: now.homeShape === 'shield' ? 'hexagon' : 'shield' }, now)).toEqual(['homeShape']);
    expect(lookChanges({ theme: { name: '', seeds } }, now)).toEqual(['theme']);
  });

  it('applies a custom theme once, reusing it the second time', () => {
    applyLook({ theme: { name: 'SOE', seeds }, homeShape: 'spiked' }, 'Imported');
    const customs = parseCustomThemes(readUserSetting(CUSTOM_THEMES_KEY, []));
    expect(customs).toHaveLength(1);
    expect(customs[0]).toMatchObject({ name: 'SOE', seeds });
    expect(readUserSetting(THEME_KEY, '')).toBe(`custom:${customs[0].id}`);
    expect(readUserSetting(HOME_SHAPE_KEY, '')).toBe('spiked');
    applyLook({ theme: { name: 'Again', seeds } }, 'Imported');
    expect(parseCustomThemes(readUserSetting(CUSTOM_THEMES_KEY, []))).toHaveLength(1);
    expect(lookChanges({ theme: { name: '', seeds } })).toEqual([]);
  });

  it('names an unnamed theme, and skips the theme when there is no room', () => {
    applyLook({ theme: { name: '', seeds } }, 'Imported');
    expect(parseCustomThemes(readUserSetting(CUSTOM_THEMES_KEY, []))[0].name).toBe('Imported');
    const many = Array.from({ length: MAX_CUSTOM_THEMES }, (_, i) =>
      ({ id: `t${i}`, name: `T${i}`, seeds: { ...seeds, accent: `#0000${String(i).padStart(2, '0')}` } }));
    writeUserSetting(CUSTOM_THEMES_KEY, many);
    writeUserSetting(THEME_KEY, 'nexum');
    const r = applyLook({ theme: { name: 'X', seeds: { ...seeds, accent: '#abcdef' } }, homeShape: 'rounded' }, 'Imported');
    expect(r.themeApplied).toBe(false);
    expect(readUserSetting(THEME_KEY, '')).toBe('nexum');
    expect(readUserSetting(HOME_SHAPE_KEY, '')).toBe('rounded');
  });
});
