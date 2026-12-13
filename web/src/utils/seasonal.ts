// Seasonal themes. In season, and while the pilot has it on (Settings >
// Appearance), the app dresses up: for Christmas, snow falls behind the map,
// some systems get a layer of snow along their top (some with icicles), and
// the colours turn festive; for Halloween, bats flit over the map, cobwebs
// hang in the corner of some systems, and the colours turn spooky. It starts on for pilots on the default colours, and off for those
// who picked their own colour theme: they opt in, and then get it all,
// festive colours in place of their theme included.
//
// The season is on <html> as data-season, so the CSS and applyTheme can see
// it without every component reading the setting.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useUserSetting } from '../hooks/useUserSetting';
import { THEME_KEY, THEME_DEFAULT, type ThemeSeeds } from './themes';

/** The pilot's switch (default: seasonalDefault). */
export const SEASONAL_KEY = 'nexum.seasonal';

/** Where the switch starts: on for the default colours, off for a pilot who
 *  picked their own theme (a preset or one they made). */
export function seasonalDefault(theme: unknown): boolean {
  return theme === undefined || theme === null || theme === '' || theme === THEME_DEFAULT;
}

/** The pilot's switch, as set or as it starts for them. */
export function useSeasonalOn(): boolean {
  const [theme] = useUserSetting<string>(THEME_KEY, THEME_DEFAULT);
  const [on] = useUserSetting<boolean | null>(SEASONAL_KEY, null);
  // Older values of a flag were strings.
  const v = (on as unknown) === 'true' ? true : (on as unknown) === 'false' ? false : on;
  return typeof v === 'boolean' ? v : seasonalDefault(theme);
}

export type Season = 'christmas' | 'halloween';

/** The season on a given day (local time), or null out of season.
 *  Christmas: 1 December to 6 January (Twelfth Night).
 *  Halloween: the week up to it, 24 October to 1 November. */
export function seasonAt(d: Date): Season | null {
  const m = d.getMonth(), day = d.getDate();
  if (m === 11 || (m === 0 && day <= 6)) return 'christmas';
  if ((m === 9 && day >= 24) || (m === 10 && day <= 1)) return 'halloween';
  return null;
}

/** Christmas colours: pine green windows, holly red buttons, links and
 *  selection, gold marks (seasonal.css adds the trim). */
export const FESTIVE_SEEDS: ThemeSeeds = {
  primary: '#3f7a5a', highlight: '#d8333f', bg: '#090d0b', accent: '#f2c14e',
};

/** Halloween colours: deep purple windows, pumpkin orange buttons, links and
 *  selection, slime green marks. */
export const SPOOKY_SEEDS: ThemeSeeds = {
  primary: '#6a4a8a', highlight: '#f07c1e', bg: '#0b0910', accent: '#9be04a',
};

/** Each season's colours. */
export const SEASON_SEEDS: Record<Season, ThemeSeeds> = {
  christmas: FESTIVE_SEEDS,
  halloween: SPOOKY_SEEDS,
};

/** A number from the system's id, so its snow is the same every time. */
function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Whether a system wears a layer of snow: about one in three. */
export function isSnowy(id: string): boolean {
  return hashId(id) % 3 === 0;
}

/** A small generator seeded from a string: each call is the next number,
 *  0 to 1, the same run for the same string every time. */
function seeded(s: string): () => number {
  let a = hashId(s) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The shape of a snowy system's cap, all in px: how thick it is, where the
 *  two lumps on top sit (% across) and how big they are, where its scallops
 *  start, and how far snow runs down each side (0: not at all). */
export interface Icicle { at: number; len: number }
export interface SnowShape {
  depth: number; lump1: number; lump1r: number; lump2: number; lump2r: number; scallop: number; left: number; right: number;
  /** Icicles hanging from it: where (% across) and how long (px). None on
   *  about two in five. */
  icicles: Icicle[];
}

export function snowShape(id: string): SnowShape {
  const next = seeded(id);
  const between = (lo: number, hi: number) => Math.round(lo + next() * (hi - lo));
  // Down the sides on about half of them: one side or both.
  const sides = next();
  const drip = () => between(14, 44);
  const shape = {
    depth: between(5, 10),
    lump1: between(8, 45), lump1r: between(4, 8),
    lump2: between(55, 92), lump2r: between(3, 7),
    scallop: between(0, 15),
    left:  sides < 0.25 || sides > 0.75 ? drip() : 0,
    right: sides >= 0.5 ? drip() : 0,
  };
  // Drawn last, so the caps above kept the shapes they had before icicles.
  const count = next() < 0.4 ? 0 : between(1, 4);
  const icicles: Icicle[] = [];
  for (let i = 0; i < count; i++) {
    // Spread across, each in its own stretch, so they don't bunch.
    const lo = 8 + (84 / count) * i, hi = 8 + (84 / count) * (i + 1) - 4;
    icicles.push({ at: between(lo, hi), len: between(7, 16) });
  }
  return { ...shape, icicles };
}

/** Whether a system has a cobweb at Halloween: about one in three, not the
 *  same ones as the snow. */
export function isWebbed(id: string): boolean {
  return hashId(`web:${id}`) % 3 === 0;
}

/** A cobweb's shape: which top corner, how big (px), and on some a spider
 *  hanging from it on a thread `drop` px long. */
export interface WebShape { corner: 'left' | 'right'; size: number; spider: boolean; drop: number }

export function webShape(id: string): WebShape {
  const next = seeded(`web:${id}`);
  return {
    corner: next() < 0.5 ? 'left' : 'right',
    size: Math.round(18 + next() * 14),
    spider: next() < 0.35,
    drop: Math.round(8 + next() * 16),
  };
}

/** The season in force now: in season and switched on. Checked again every
 *  hour, so a tab left open sees the season start and end. */
export function useSeason(): Season | null {
  const on = useSeasonalOn();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60 * 60_000);
    return () => clearInterval(id);
  }, []);
  return on ? seasonAt(now) : null;
}

/** The season currently on <html>. */
export function currentSeason(): Season | null {
  const s = document.documentElement.dataset.season;
  return s === 'christmas' || s === 'halloween' ? s : null;
}

// The season the page is dressed for, for the decorations on every system:
// one shared value rather than a useSeason (and its timer) per system.
const seasonListeners = new Set<() => void>();

/** Dress the page for a season (data-season on <html>), or undress it. */
export function setActiveSeason(s: Season | null): void {
  if (currentSeason() === s) return;
  if (s) document.documentElement.dataset.season = s;
  else delete document.documentElement.dataset.season;
  seasonListeners.forEach((fn) => fn());
}

export function useActiveSeason(): Season | null {
  return useSyncExternalStore(
    (fn) => { seasonListeners.add(fn); return () => { seasonListeners.delete(fn); }; },
    currentSeason,
  );
}
