// Seasonal themes. In season, and unless the pilot turns it off (Settings >
// Appearance), the app dresses up: for Christmas, snow falls behind the map,
// some systems get a layer of snow along their top, and the default colours
// turn festive. A pilot's own choice of colour theme is left alone.
//
// The season is on <html> as data-season, so the CSS and applyTheme can see
// it without every component reading the setting.

import { useEffect, useState } from 'react';
import { useUserSetting } from '../hooks/useUserSetting';
import type { ThemeSeeds } from './themes';

/** The pilot's switch: on by default. */
export const SEASONAL_KEY = 'nexum.seasonal';

export type Season = 'christmas';

/** The season on a given day (local time), or null out of season.
 *  Christmas: 1 December to 6 January (Twelfth Night). */
export function seasonAt(d: Date): Season | null {
  const m = d.getMonth(), day = d.getDate();
  if (m === 11 || (m === 0 && day <= 6)) return 'christmas';
  return null;
}

/** Christmas colours: pine green windows, berry red highlights, gold marks. */
export const FESTIVE_SEEDS: ThemeSeeds = {
  primary: '#3f7a5a', highlight: '#e0505a', bg: '#090d0b', accent: '#e8c060',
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

/** The shape of a snowy system's cap, all in px: how thick it is, where the
 *  two lumps on top sit (% across) and how big they are, where its scallops
 *  start, and how far snow runs down each side (0: not at all). */
export interface SnowShape { depth: number; lump1: number; lump1r: number; lump2: number; lump2r: number; scallop: number; left: number; right: number }

export function snowShape(id: string): SnowShape {
  // A small generator seeded from the id: each call is the next number.
  let a = hashId(id) || 1;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (lo: number, hi: number) => Math.round(lo + next() * (hi - lo));
  // Down the sides on about half of them: one side or both.
  const sides = next();
  const drip = () => between(14, 44);
  return {
    depth: between(5, 10),
    lump1: between(8, 45), lump1r: between(4, 8),
    lump2: between(55, 92), lump2r: between(3, 7),
    scallop: between(0, 15),
    left:  sides < 0.25 || sides > 0.75 ? drip() : 0,
    right: sides >= 0.5 ? drip() : 0,
  };
}

/** The season in force now: in season and switched on. Checked again every
 *  hour, so a tab left open sees the season start and end. */
export function useSeason(): Season | null {
  const [on] = useUserSetting<boolean>(SEASONAL_KEY, true);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60 * 60_000);
    return () => clearInterval(id);
  }, []);
  const season = seasonAt(now);
  const off = (on as unknown) === false || (on as unknown) === 'false';
  return off ? null : season;
}

/** The season currently on <html>. */
export function currentSeason(): Season | null {
  return document.documentElement.dataset.season === 'christmas' ? 'christmas' : null;
}
