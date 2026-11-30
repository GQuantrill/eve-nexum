import { api } from '../api/client';
import type { Sighting } from '../utils/pilotWatch';
import { createPolledStore, type PolledStore } from './createPolledStore';

// Sightings of some pilots, on every map the pilot can see or just one.
// Refreshed every minute while shown, and at once after a paste
// (refreshPilotSightings), since our own paste doesn't echo back.
//
// One polled store per request URL: the map and the Intel pane asking for the
// same pilots share one poll, and so do other tabs and pop-outs (crossTab).

const REFRESH_MS = 60_000;
const MAX_IDS = 500;

/** Returned when no pilots are asked for. One shared array, so callers that
 *  memoise on it (the map's heatmap and sightings contexts) stay stable. */
export const NO_SIGHTINGS: Sighting[] = [];

const stores = new Map<string, PolledStore<Sighting[] | null>>();

function storeFor(url: string): PolledStore<Sighting[] | null> {
  let s = stores.get(url);
  if (!s) {
    s = createPolledStore<Sighting[] | null>({
      // A map filter for a map no longer visible answers 404: show nothing.
      fetch: () => api<Sighting[]>(url).catch(() => NO_SIGHTINGS),
      pollMs: REFRESH_MS,
      empty: null,
      equals: (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b),
      crossTab: {
        key: `pilotSightings:${url}`,
        serialize: (v) => v,
        deserialize: (j) => (Array.isArray(j) ? (j as Sighting[]) : NO_SIGHTINGS),
      },
    });
    stores.set(url, s);
  }
  return s;
}

// Stands in when nothing is asked for, so the hook below always calls `use`.
const idle = createPolledStore<Sighting[] | null>({
  fetch: async () => NO_SIGHTINGS, pollMs: REFRESH_MS, empty: NO_SIGHTINGS,
});

export function refreshPilotSightings(): void {
  stores.forEach((s) => s.refresh());
}

export function sightingsUrl(ids: number[], mapId: string): string {
  const wanted = [...new Set(ids)].sort((a, b) => a - b).slice(0, MAX_IDS).join(',');
  return wanted
    ? `/api/pilots/sightings?ids=${wanted}${mapId ? `&mapId=${encodeURIComponent(mapId)}` : ''}`
    : '';
}

/** null while the first load is on its way. An empty id list is NO_SIGHTINGS. */
export function usePilotSightings(ids: number[], mapId: string): Sighting[] | null {
  const url = sightingsUrl(ids, mapId);
  const rows = (url ? storeFor(url) : idle).use(!!url);
  return url ? rows : NO_SIGHTINGS;
}
