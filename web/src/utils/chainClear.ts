// Chain numbers cleared and put back by hand (server: services/chainNumber.ts
// clearChainNumbers / restoreChainNumbers). Turning chain numbers off leaves
// them on the map, since they are in the pilots' bookmarks too; these take
// them off and put them back. The map's live updates carry the change to
// every open copy, this one included.
import { api } from '../api/client';

export interface ClearedCounts { last: number; all: number }

/** Fired after a clear or restore here, so the Bookmarks section recounts. */
export const CHAIN_CLEARED_EVENT = 'nexum:chain-cleared';

function changed(counts: ClearedCounts): void {
  window.dispatchEvent(new CustomEvent<ClearedCounts>(CHAIN_CLEARED_EVENT, { detail: counts }));
}

export function clearedChainCounts(mapId: string): Promise<ClearedCounts> {
  return api<ClearedCounts>(`/api/maps/${mapId}/chain-numbers/cleared`);
}

/** Clear every chain number on the map, or only those of `systemIds`. */
export async function clearChainNumbers(mapId: string, systemIds?: string[]): Promise<number> {
  const r = await api<ClearedCounts & { cleared: number }>(`/api/maps/${mapId}/chain-numbers/clear`, {
    method: 'POST', body: JSON.stringify(systemIds ? { systemIds } : {}),
  });
  changed(r);
  return r.cleared;
}

/** Put back the numbers of the last clear, or of every clear still kept. */
export async function restoreChainNumbers(mapId: string, scope: 'last' | 'all'): Promise<number> {
  const r = await api<ClearedCounts & { restored: number }>(`/api/maps/${mapId}/chain-numbers/restore`, {
    method: 'POST', body: JSON.stringify({ scope }),
  });
  changed(r);
  return r.restored;
}
