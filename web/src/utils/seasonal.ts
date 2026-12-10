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

/** Whether a system wears a layer of snow: about one in three, picked from
 *  its id so the same systems stay snowy. */
export function isSnowy(id: string): boolean {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 3 === 0;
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
