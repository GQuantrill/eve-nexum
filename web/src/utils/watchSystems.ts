// Watching systems by name, for the map's right-click menu. An entry counts as
// "the system's" when it watches exactly that name with no extra criteria.
import type { WatchEntry } from '../types';

const norm = (s: string) => s.trim().toLowerCase();
const watches = (e: WatchEntry, name: string) =>
  e.match.by === 'system' && !e.criteria?.length && norm(e.match.query) === norm(name);

export const watchEntryFor = (items: WatchEntry[], name: string): WatchEntry | undefined =>
  items.find((e) => watches(e, name));

/** The watchlist's group names, in list order. */
export const watchGroups = (items: WatchEntry[]): string[] =>
  [...new Set(items.flatMap((e) => (e.group ? [e.group] : [])))];

/** Put systems in a group (none = the ungrouped list). One already watched
 *  moves there with its marker and note. `full` when the cap left some out. */
export function watchSystems(
  items: WatchEntry[], names: string[], group: string | undefined, max: number, newId: () => string,
): { items: WatchEntry[]; full: boolean } {
  let next = items, full = false;
  for (const name of names) {
    const have = watchEntryFor(next, name);
    if (have) next = next.map((e) => (e === have ? { ...e, group } : e));
    else if (next.length >= max) full = true;
    else next = [...next, { id: newId(), match: { by: 'system', query: name }, note: '', marker: 'watch', ...(group ? { group } : {}) }];
  }
  return { items: next, full };
}

export const unwatchSystems = (items: WatchEntry[], names: string[]): WatchEntry[] =>
  items.filter((e) => !names.some((n) => watches(e, n)));
