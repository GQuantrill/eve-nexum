import { describe, it, expect, vi } from 'vitest';

vi.mock('../api/client', () => ({ api: vi.fn(), apiUrl: (p: string) => p }));

import type { AuthUser } from '../context/AuthContext';
import { settingsFileFrom, parseSettingsFile, settingsCount, SETTINGS_FILE_KIND, MAX_FILE_BYTES } from './settingsTransfer';
import { MAP_FILTER_KEY } from './pilotWatch';

const user = {
  compactMode: true, snapToGrid: false, showMinimap: true, uniformSize: true, showStatics: true,
  easyConnect: false, connectionThickness: 'thick', routeMode: 'secure', uiZoom: 1.1,
  panelOrder: ['signatures', 'notes'],
  uiSettings: { 'nexum.theme': 'amarr', 'nexum.watchlist': [30000142], [MAP_FILTER_KEY]: 'abc-map-id' },
} as unknown as AuthUser;

describe('settings files', () => {
  it('round-trips settings, preferences and language, minus this server\'s own ids', () => {
    const file = settingsFileFrom(user, 'de');
    expect(file.settings).toEqual({ 'nexum.theme': 'amarr', 'nexum.watchlist': [30000142] });
    const back = parseSettingsFile(JSON.stringify(file));
    expect(back).toEqual(file);
    expect(back?.prefs).toMatchObject({ connectionThickness: 'thick', routeMode: 'secure', uiZoom: 1.1 });
    expect(settingsCount(back!)).toBe(2 + 10 + 1);
  });

  it('turns away anything that isn\'t a settings file', () => {
    expect(parseSettingsFile('not json')).toBeNull();
    expect(parseSettingsFile('[]')).toBeNull();
    expect(parseSettingsFile(JSON.stringify({ kind: 'other', v: 1, settings: {} }))).toBeNull();
    expect(parseSettingsFile(JSON.stringify({ kind: SETTINGS_FILE_KIND, v: 2, settings: {} }))).toBeNull();
    expect(parseSettingsFile(JSON.stringify({ kind: SETTINGS_FILE_KIND, v: 1, settings: [] }))).toBeNull();
    expect(parseSettingsFile(' '.repeat(MAX_FILE_BYTES + 1))).toBeNull();
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`nexum.k${i}`, 1]));
    expect(parseSettingsFile(JSON.stringify({ kind: SETTINGS_FILE_KIND, v: 1, settings: many }))).toBeNull();
  });

  it('drops the parts that are the wrong shape and keeps the rest', () => {
    const f = parseSettingsFile(JSON.stringify({
      kind: SETTINGS_FILE_KIND, v: 1, exportedAt: 5, lang: 'xx',
      prefs: { compactMode: 'yes', connectionThickness: 'huge', routeMode: 'safer', uiZoom: 9, panelOrder: [1], extra: true },
      settings: { 'nexum.theme': 'caldari', 'other.key': 1, [MAP_FILTER_KEY]: 'x' },
    }));
    expect(f).toEqual({
      kind: SETTINGS_FILE_KIND, v: 1, exportedAt: '',
      prefs: { routeMode: 'safer', uiZoom: 1.5 }, settings: { 'nexum.theme': 'caldari' },
    });
  });
});
