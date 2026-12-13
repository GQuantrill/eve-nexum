// An appearance code: the whole look of nexum as one pasteable string, so a
// pilot can make another client (another account, or a corpmate's) look the
// same. Settings > Appearance > Appearance code.
//
//   nexum-look:<base64url of a small JSON object>
//
// It carries the theme (a custom theme's name and colours with it), theme
// intensity, font size, density, colour vision, the map background colour,
// grid colour and background choice, the home and you-are-here markers, and
// the background picture's fit and dim -- not the picture itself (up to
// 20 MB). Every value is checked on the way in, as the code comes from
// someone else: anything unknown or malformed is dropped, never applied.
//
// Four EVE theme colours ("#FFE500,#FFFC00,#00000A,#804719", as EVE copies
// a theme) paste in too, as a theme alone.
import { readUserSetting, writeUserSetting } from '../hooks/useUserSetting';
import { useMapStore } from '../store/mapStore';
import {
  THEMES, THEME_KEY, THEME_DEFAULT, CUSTOM_THEMES_KEY, THEME_INTENSITY_KEY, THEME_INTENSITY_DEFAULT,
  MAX_CUSTOM_THEMES, MAX_THEME_NAME, SEED_KEYS, type ThemeSeeds, type CustomTheme,
  parseCustomThemes, resolveTheme, customThemeValue, newCustomThemeId, normaliseIntensity,
  formatEveTheme, parseEveTheme,
} from './themes';
import {
  HOME_COLOR_KEY, HERE_COLOR_KEY, HERE_PULSE_KEY, HOME_SHAPE_KEY, HOME_COLOR_DEFAULT, HERE_COLOR_DEFAULT,
  HOME_SHAPES, HERE_PULSES, HOME_SHAPE_DEFAULT, HERE_PULSE_DEFAULT,
} from './mapMarkers';
import {
  MAP_BG_COLOR_KEY, MAP_BG_COLOR_DEFAULT, MAP_BG_THEME, GRID_COLOR_KEY, BG_CHOICE_KEY, BG_CHOICE_DEFAULT,
  BG_FITS, type BgFit, setBgFit, setBgDim, readBgFitDim,
} from './mapBackground';

const PREFIX = 'nexum-look:';
const VERSION = 1;

/** The look, as carried in a code. Every field optional: a code from an
 *  older or newer nexum may lack some, and only what's there is applied. */
export interface Look {
  theme?: { preset: string } | { name: string; seeds: ThemeSeeds };
  intensity?: number;
  fontSize?: number;
  density?: string;
  colorVision?: string;
  homeColor?: string;
  homeShape?: string;
  hereColor?: string;
  herePulse?: string;
  mapBgColor?: string;
  gridColor?: string;
  bgChoice?: string;
  bgFit?: BgFit;
  bgDim?: number;
}
export type LookField = keyof Look;

export const DENSITIES = ['comfortable', 'compact', 'dense'];
export const COLOR_VISIONS = ['off', 'deuteranopia', 'protanopia', 'tritanopia'];
const HEX = /^#[0-9a-f]{6}$/i;
const BG_ID = /^[A-Za-z0-9_-]{1,64}$/;

const num = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : undefined;
const hex = (v: unknown): string | undefined => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : undefined);
// '' = the default; MAP_BG_THEME = follow the theme.
const bgId = (v: unknown): string | undefined => (typeof v === 'string' && BG_ID.test(v) ? v : undefined);
const colourOrDefault = (v: unknown): string | undefined =>
  v === '' || v === MAP_BG_THEME ? (v as string) : hex(v);

/** This client's look now. */
export function currentLook(): Look {
  const customs = parseCustomThemes(readUserSetting<unknown>(CUSTOM_THEMES_KEY, []));
  const r = resolveTheme(readUserSetting<string>(THEME_KEY, THEME_DEFAULT), customs);
  const { fit, dim } = readBgFitDim();
  return {
    theme: r.kind === 'custom' ? { name: r.theme.name, seeds: { ...r.theme.seeds } } : { preset: r.id },
    intensity: normaliseIntensity(readUserSetting<number>(THEME_INTENSITY_KEY, THEME_INTENSITY_DEFAULT)),
    fontSize: useMapStore.getState().uiZoom,
    density: oneOf(readUserSetting<string>('nexum.ui.density', 'comfortable'), DENSITIES) ?? 'comfortable',
    colorVision: oneOf(readUserSetting<string>('nexum.a11y.colorVision', 'off'), COLOR_VISIONS) ?? 'off',
    homeColor: hex(readUserSetting<string>(HOME_COLOR_KEY, HOME_COLOR_DEFAULT)) ?? HOME_COLOR_DEFAULT,
    homeShape: oneOf(readUserSetting<string>(HOME_SHAPE_KEY, HOME_SHAPE_DEFAULT), HOME_SHAPES) ?? HOME_SHAPE_DEFAULT,
    hereColor: hex(readUserSetting<string>(HERE_COLOR_KEY, HERE_COLOR_DEFAULT)) ?? HERE_COLOR_DEFAULT,
    herePulse: oneOf(readUserSetting<string>(HERE_PULSE_KEY, HERE_PULSE_DEFAULT), HERE_PULSES) ?? HERE_PULSE_DEFAULT,
    mapBgColor: colourOrDefault(readUserSetting<string>(MAP_BG_COLOR_KEY, MAP_BG_COLOR_DEFAULT)) ?? MAP_BG_COLOR_DEFAULT,
    gridColor: colourOrDefault(readUserSetting<string>(GRID_COLOR_KEY, '')) ?? '',
    bgChoice: bgId(readUserSetting<string>(BG_CHOICE_KEY, BG_CHOICE_DEFAULT)) ?? BG_CHOICE_DEFAULT,
    bgFit: fit,
    bgDim: dim,
  };
}

// Short keys keep the code short enough to paste in a chat line.
const SHORT: Record<Exclude<LookField, 'theme'>, string> = {
  intensity: 'ti', fontSize: 'fs', density: 'de', colorVision: 'cv', homeColor: 'hc', homeShape: 'hs',
  hereColor: 'rc', herePulse: 'rp', mapBgColor: 'bc', gridColor: 'gc', bgChoice: 'bg', bgFit: 'bf', bgDim: 'bd',
};

const toB64 = (s: string): string => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64 = (s: string): string => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

export function encodeLook(look: Look): string {
  const o: Record<string, unknown> = { v: VERSION };
  if (look.theme) {
    o.th = 'preset' in look.theme ? look.theme.preset : { n: look.theme.name, c: formatEveTheme(look.theme.seeds) };
  }
  for (const [k, s] of Object.entries(SHORT) as [Exclude<LookField, 'theme'>, string][]) {
    if (look[k] !== undefined) o[s] = look[k];
  }
  return PREFIX + toB64(JSON.stringify(o));
}

/** What a pasted text is: a code (only its valid parts), EVE theme colours
 *  (as a theme alone), or null if it's neither. */
export function decodeLook(text: string): Look | null {
  const s = text.trim();
  if (!s.startsWith(PREFIX)) {
    const seeds = parseEveTheme(s);
    return seeds ? { theme: { name: '', seeds } } : null;
  }
  let o: Record<string, unknown>;
  try {
    // A real code is well under 1 KB: don't decode a pasted novel.
    if (s.length > 4096) return null;
    const parsed: unknown = JSON.parse(fromB64(s.slice(PREFIX.length)));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    o = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const look: Look = {};
  const th = o.th;
  if (typeof th === 'string' && THEMES.some((p) => p.id === th)) look.theme = { preset: th };
  else if (th && typeof th === 'object') {
    const { n, c } = th as { n?: unknown; c?: unknown };
    const seeds = typeof c === 'string' ? parseEveTheme(c) : null;
    if (seeds) look.theme = { name: typeof n === 'string' ? n.slice(0, MAX_THEME_NAME) : '', seeds };
  }
  const intensity = num(o[SHORT.intensity], 0, 200);
  if (intensity !== undefined) look.intensity = Math.round(intensity);
  const fs = num(o[SHORT.fontSize], 0.8, 1.5);
  if (fs !== undefined) look.fontSize = fs;
  look.density = oneOf(o[SHORT.density], DENSITIES);
  look.colorVision = oneOf(o[SHORT.colorVision], COLOR_VISIONS);
  look.homeColor = hex(o[SHORT.homeColor]);
  look.homeShape = oneOf(o[SHORT.homeShape], HOME_SHAPES);
  look.hereColor = hex(o[SHORT.hereColor]);
  look.herePulse = oneOf(o[SHORT.herePulse], HERE_PULSES);
  look.mapBgColor = colourOrDefault(o[SHORT.mapBgColor]);
  look.gridColor = colourOrDefault(o[SHORT.gridColor]);
  look.bgChoice = bgId(o[SHORT.bgChoice]);
  look.bgFit = oneOf(o[SHORT.bgFit], BG_FITS);
  const dim = num(o[SHORT.bgDim], 0, 90);
  if (dim !== undefined) look.bgDim = Math.round(dim);
  for (const k of Object.keys(look) as LookField[]) if (look[k] === undefined) delete look[k];
  return Object.keys(look).length ? look : null;
}

const sameSeeds = (a: ThemeSeeds, b: ThemeSeeds) => SEED_KEYS.every((k) => a[k].toLowerCase() === b[k].toLowerCase());

/** The fields of `look` that differ from `now`, in display order. */
export function lookChanges(look: Look, now: Look = currentLook()): LookField[] {
  const out: LookField[] = [];
  for (const k of Object.keys(look) as LookField[]) {
    const a = look[k], b = now[k];
    if (k === 'theme') {
      const x = a as Look['theme'], y = b as Look['theme'];
      const same = !!x && !!y && ('preset' in x
        ? 'preset' in y && x.preset === y.preset
        : !('preset' in y) && sameSeeds(x.seeds, y.seeds));
      if (!same) out.push(k);
    } else if (a !== b) out.push(k);
  }
  return out;
}

/** Apply a look. A custom theme is reused if this client already has one with
 *  the same colours, else added to its themes. Returns false for the theme
 *  when there was no room for another (the rest is still applied). */
export function applyLook(look: Look, defaultThemeName: string): { themeApplied: boolean } {
  let themeApplied = true;
  const t = look.theme;
  if (t && 'preset' in t) writeUserSetting(THEME_KEY, t.preset);
  else if (t) {
    const customs: CustomTheme[] = parseCustomThemes(readUserSetting<unknown>(CUSTOM_THEMES_KEY, []));
    const have = customs.find((c) => sameSeeds(c.seeds, t.seeds));
    if (have) writeUserSetting(THEME_KEY, customThemeValue(have.id));
    else if (customs.length < MAX_CUSTOM_THEMES) {
      const id = newCustomThemeId();
      writeUserSetting(CUSTOM_THEMES_KEY, [...customs, { id, name: t.name || defaultThemeName, seeds: { ...t.seeds } }]);
      writeUserSetting(THEME_KEY, customThemeValue(id));
    } else themeApplied = false;
  }
  if (look.intensity !== undefined) writeUserSetting(THEME_INTENSITY_KEY, look.intensity);
  if (look.fontSize !== undefined) useMapStore.getState().setUiZoom(look.fontSize);
  if (look.density !== undefined) writeUserSetting('nexum.ui.density', look.density);
  if (look.colorVision !== undefined) writeUserSetting('nexum.a11y.colorVision', look.colorVision);
  if (look.homeColor !== undefined) writeUserSetting(HOME_COLOR_KEY, look.homeColor);
  if (look.homeShape !== undefined) writeUserSetting(HOME_SHAPE_KEY, look.homeShape);
  if (look.hereColor !== undefined) writeUserSetting(HERE_COLOR_KEY, look.hereColor);
  if (look.herePulse !== undefined) writeUserSetting(HERE_PULSE_KEY, look.herePulse);
  if (look.mapBgColor !== undefined) writeUserSetting(MAP_BG_COLOR_KEY, look.mapBgColor);
  if (look.gridColor !== undefined) writeUserSetting(GRID_COLOR_KEY, look.gridColor);
  if (look.bgChoice !== undefined) writeUserSetting(BG_CHOICE_KEY, look.bgChoice);
  if (look.bgFit !== undefined) setBgFit(look.bgFit);
  if (look.bgDim !== undefined) setBgDim(look.bgDim);
  return { themeApplied };
}

