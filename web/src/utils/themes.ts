// Colour themes. The colours themselves live in styles/themes.css, worked out
// from four seeds per theme; the preset seeds are repeated here for the
// swatches in the picker. The default (nexum) is tokens.css as it is.
//
// A pilot's own themes (CUSTOM_THEMES_KEY, synced) are the same four seeds:
// picking one sets data-theme="custom" and puts its seeds on <html> inline,
// and themes.css derives everything else exactly as for a preset.

import { useSyncExternalStore } from 'react';
import { currentSeason, SEASON_SEEDS } from './seasonal';

export const THEME_KEY = 'nexum.theme';
export const THEME_DEFAULT = 'nexum';
export const CUSTOM_THEMES_KEY = 'nexum.customThemes';
export const MAX_CUSTOM_THEMES = 10;
export const MAX_THEME_NAME = 30;

export interface ThemeSeeds { primary: string; highlight: string; bg: string; accent: string }
export interface CustomTheme { id: string; name: string; seeds: ThemeSeeds }

export const SEED_KEYS: (keyof ThemeSeeds)[] = ['primary', 'highlight', 'bg', 'accent'];

export type PresetThemeId = 'nexum' | 'amarr' | 'caldari' | 'gallente' | 'minmatar' | 'carbon' | 'photon';
export const THEMES: { id: PresetThemeId; seeds: ThemeSeeds }[] = [
  { id: 'nexum',    seeds: { primary: '#3a4a6a', highlight: '#5a9af8', bg: '#0a0e1a', accent: '#5a9af8' } },
  { id: 'amarr',    seeds: { primary: '#a8916f', highlight: '#e8c872', bg: '#0c0b09', accent: '#e8955a' } },
  { id: 'caldari',  seeds: { primary: '#8fbfd8', highlight: '#5cc0b5', bg: '#090c0e', accent: '#d9953f' } },
  { id: 'gallente', seeds: { primary: '#6a9d86', highlight: '#86c2a6', bg: '#090d0b', accent: '#e8955a' } },
  { id: 'minmatar', seeds: { primary: '#c06a52', highlight: '#e0866a', bg: '#0e0a09', accent: '#e8b45a' } },
  { id: 'carbon',   seeds: { primary: '#9a9a9a', highlight: '#d8d8d8', bg: '#0a0a0a', accent: '#e8955a' } },
  { id: 'photon',   seeds: { primary: '#5c8fb3', highlight: '#6fa9d2', bg: '#0a0d11', accent: '#e8955a' } },
];

const HEX = /^#[0-9a-f]{6}$/i;
const CUSTOM_ID = /^[a-z0-9]{1,16}$/;
/** The theme setting's value for a custom theme. */
export const customThemeValue = (id: string): string => `custom:${id}`;

/** The org's colour theme: set by a corp or alliance admin (Admin > Org
 *  defaults), it comes with the signed-in user (/auth/me) and is the theme
 *  for anyone who hasn't picked one: the server makes 'org' the theme
 *  setting's org default. A member who picks another can come back to it in
 *  the picker. */
export const ORG_THEME_VALUE = 'org';
export interface OrgTheme { scope: 'corp' | 'alliance'; name: string; seeds: ThemeSeeds }

let orgTheme: OrgTheme | null = null;
const orgListeners = new Set<() => void>();

/** An org theme from the server, or null when it isn't one. */
export function parseOrgTheme(v: unknown): OrgTheme | null {
  if (!v || typeof v !== 'object') return null;
  const { scope, name, seeds } = v as Partial<OrgTheme>;
  if ((scope !== 'corp' && scope !== 'alliance') || !seeds
    || !SEED_KEYS.every((k) => typeof seeds[k] === 'string' && HEX.test(seeds[k]))) return null;
  return {
    scope, name: typeof name === 'string' ? name.slice(0, MAX_THEME_NAME) : '',
    seeds: Object.fromEntries(SEED_KEYS.map((k) => [k, seeds[k]])) as unknown as ThemeSeeds,
  };
}

export function setOrgTheme(v: unknown): void {
  const next = parseOrgTheme(v);
  if (JSON.stringify(next) === JSON.stringify(orgTheme)) return;
  orgTheme = next;
  orgListeners.forEach((fn) => fn());
}

export const getOrgTheme = (): OrgTheme | null => orgTheme;

export function useOrgTheme(): OrgTheme | null {
  return useSyncExternalStore(
    (fn) => { orgListeners.add(fn); return () => { orgListeners.delete(fn); }; },
    getOrgTheme,
  );
}

// The open map's own colour theme (Map settings > Map colours): everyone on
// the map sees it, ahead of their own theme and the season's colours, so maps
// are easy to tell apart. Null when the map has none or the pilot has turned
// map colours off (MAP_THEMES_KEY).
export const MAP_THEMES_KEY = 'nexum.mapThemes';
export interface MapTheme { name: string; seeds: ThemeSeeds }
let mapTheme: MapTheme | null = null;
const mapListeners = new Set<() => void>();

/** A map's theme as the server sends it ({ name, seeds }), or null. */
export function parseMapTheme(v: unknown): MapTheme | null {
  if (!v || typeof v !== 'object') return null;
  const { name, seeds } = v as { name?: unknown; seeds?: Record<string, unknown> };
  if (!seeds || typeof seeds !== 'object'
    || !SEED_KEYS.every((k) => typeof seeds[k] === 'string' && HEX.test(seeds[k] as string))) return null;
  return {
    name: typeof name === 'string' ? name.slice(0, MAX_THEME_NAME) : '',
    seeds: Object.fromEntries(SEED_KEYS.map((k) => [k, (seeds[k] as string).toLowerCase()])) as unknown as ThemeSeeds,
  };
}

export function setMapTheme(v: unknown): void {
  const next = parseMapTheme(v);
  if (JSON.stringify(next) === JSON.stringify(mapTheme)) return;
  mapTheme = next;
  mapListeners.forEach((fn) => fn());
}

export const getMapTheme = (): MapTheme | null => mapTheme;

export function useMapTheme(): MapTheme | null {
  return useSyncExternalStore(
    (fn) => { mapListeners.add(fn); return () => { mapListeners.delete(fn); }; },
    getMapTheme,
  );
}

/** The stored list, keeping only well-formed entries (it is synced, so it may
 *  have been written by an older or newer client). */
export function parseCustomThemes(v: unknown): CustomTheme[] {
  if (!Array.isArray(v)) return [];
  const out: CustomTheme[] = [];
  for (const t of v) {
    if (!t || typeof t !== 'object') continue;
    const { id, name, seeds } = t as Partial<CustomTheme>;
    if (typeof id !== 'string' || !CUSTOM_ID.test(id) || out.some((o) => o.id === id)) continue;
    if (!seeds || !SEED_KEYS.every((k) => typeof seeds[k] === 'string' && HEX.test(seeds[k]))) continue;
    out.push({ id, name: typeof name === 'string' ? name.slice(0, MAX_THEME_NAME) : '', seeds: { ...seeds } });
    if (out.length >= MAX_CUSTOM_THEMES) break;
  }
  return out;
}

export function newCustomThemeId(): string {
  return Math.random().toString(36).slice(2, 10) || 'theme';
}

/** What the theme setting points at: a preset id, a custom theme, the org's
 *  theme, or the default when it points at nothing (a deleted custom theme,
 *  or the org's once it is cleared). */
export function resolveTheme(v: unknown, customs: CustomTheme[]):
  { kind: 'preset'; id: string } | { kind: 'custom' | 'org'; theme: CustomTheme } {
  if (v === ORG_THEME_VALUE && orgTheme) {
    return { kind: 'org', theme: { id: ORG_THEME_VALUE, name: orgTheme.name, seeds: orgTheme.seeds } };
  }
  if (typeof v === 'string' && v.startsWith('custom:')) {
    const theme = customs.find((c) => customThemeValue(c.id) === v);
    if (theme) return { kind: 'custom', theme };
  }
  return { kind: 'preset', id: THEMES.some((t) => t.id === v) ? (v as string) : THEME_DEFAULT };
}

/** The setting value the picker should show as chosen. */
export function normaliseTheme(v: unknown, customs: CustomTheme[] = []): string {
  const r = resolveTheme(v, customs);
  if (r.kind === 'preset') return r.id;
  return r.kind === 'org' ? ORG_THEME_VALUE : customThemeValue(r.theme.id);
}

const SEED_VARS: Record<keyof ThemeSeeds, string> = {
  primary: '--th-primary', highlight: '--th-highlight', bg: '--th-bg', accent: '--th-accent',
};

/** Put a theme on <html>: a preset by name, or custom seeds inline. The
 *  default sets nothing. */
export function applySeeds(seeds: ThemeSeeds | null, presetId = THEME_DEFAULT): void {
  const root = document.documentElement;
  for (const k of SEED_KEYS) root.style.removeProperty(SEED_VARS[k]);
  delete root.dataset.festive;
  if (seeds) {
    root.dataset.theme = 'custom';
    for (const k of SEED_KEYS) root.style.setProperty(SEED_VARS[k], seeds[k]);
  } else if (presetId === THEME_DEFAULT) {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = presetId;
  }
}

/** How strongly the primary tints windows, borders and text: a percentage,
 *  100 as the theme was made. */
export const THEME_INTENSITY_KEY = 'nexum.themeIntensity';
export const THEME_INTENSITY_DEFAULT = 100;
export const THEME_INTENSITY_MIN = 0;
export const THEME_INTENSITY_MAX = 200;

export function normaliseIntensity(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.max(THEME_INTENSITY_MIN, Math.min(THEME_INTENSITY_MAX, Math.round(v)))
    : THEME_INTENSITY_DEFAULT;
}

export function applyIntensity(v: unknown): void {
  document.documentElement.style.setProperty('--th-k', String(normaliseIntensity(v) / 100));
}

/** Put the chosen theme on <html>. The default (Nexum) keeps tokens.css as
 *  it is, unless its intensity is changed: then it is worked out from its
 *  seeds like any other theme, so the intensity has something to scale. */
export function applyTheme(v: unknown, customs: CustomTheme[] = [], intensity: unknown = THEME_INTENSITY_DEFAULT): void {
  const r = resolveTheme(v, customs);
  applyIntensity(intensity);
  // In season, for a pilot with the seasonal theme on (utils/seasonal.ts),
  // the colours are festive, whatever theme they have chosen.
  const season = currentSeason();
  // The map's own colours come first: they are how its pilots tell it apart.
  // The season's snow or bats still fall (data-season), only the colours yield.
  if (mapTheme) applySeeds(mapTheme.seeds);
  else if (season) {
    applySeeds(SEASON_SEEDS[season]);
    // The season's toolbars, sidebars, menus and systems (seasonal.css).
    document.documentElement.dataset.festive = season;
  }
  else if (r.kind !== 'preset') applySeeds(r.theme.seeds);
  else if (r.id === THEME_DEFAULT && normaliseIntensity(intensity) !== THEME_INTENSITY_DEFAULT) applySeeds(THEMES[0].seeds);
  else applySeeds(null, r.id);
}

/** Seeds to start a new theme from: the current one's. */
export function seedsOf(v: unknown, customs: CustomTheme[]): ThemeSeeds {
  const r = resolveTheme(v, customs);
  return { ...(r.kind !== 'preset' ? r.theme.seeds : THEMES.find((t) => t.id === r.id)!.seeds) };
}

/** Relative luminance (WCAG), 0 black to 1 white. */
export function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((u) => (u <= 0.03928 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** nexum's text is light, so a theme's background has to stay dark. */
export const MAX_BG_LUMINANCE = 0.03;

/** A theme as EVE copies one: its four colours, comma-separated, in the same
 *  order as the seeds -- e.g. "#FFE500,#FFFC00,#00000A,#804719". */
export function formatEveTheme(seeds: ThemeSeeds): string {
  return SEED_KEYS.map((k) => seeds[k].toUpperCase()).join(',');
}

/** Read colours pasted from EVE (or shared from nexum): four hex colours,
 *  '#' optional, split by commas and/or spaces. Null if it isn't that. */
export function parseEveTheme(text: string): ThemeSeeds | null {
  const parts = text.trim().split(/[\s,;]+/).filter(Boolean);
  if (parts.length !== SEED_KEYS.length) return null;
  const hex = parts.map((p) => (p.startsWith('#') ? p : `#${p}`).toLowerCase());
  if (!hex.every((h) => HEX.test(h))) return null;
  return Object.fromEntries(SEED_KEYS.map((k, i) => [k, hex[i]])) as unknown as ThemeSeeds;
}
