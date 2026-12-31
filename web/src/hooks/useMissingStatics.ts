import { useMapStore } from '../store/mapStore';
import { missingStaticsIndex } from '../utils/missingStatics';
import type { MapConnection, MapSystem } from '../types';
import type { WhSig } from '../utils/undivedWormholes';

// Statics not found yet, by system (utils/missingStatics.ts). Every system node
// asks; the inputs are the same for all of them, so the last answer is reused.
let last: { systems: MapSystem[]; conns: MapConnection[]; sigs: Record<string, WhSig[]>; out: Record<string, string[]> } | null = null;

function cachedIndex(systems: MapSystem[], conns: MapConnection[], sigs: Record<string, WhSig[]>): Record<string, string[]> {
  if (!last || last.systems !== systems || last.conns !== conns || last.sigs !== sigs) {
    last = { systems, conns, sigs, out: missingStaticsIndex(systems, conns, sigs) };
  }
  return last.out;
}

export function useMissingStatics(): Record<string, string[]> {
  const systems = useMapStore((s) => s.map.systems);
  const conns = useMapStore((s) => s.map.connections);
  const sigs = useMapStore((s) => s.whSigsBySystem);
  return cachedIndex(systems, conns, sigs);
}

/** One system's missing statics, joined ('' for none), only while the Content
 *  filter's Missing statics is on. A string, so a node re-renders only when its
 *  own answer changes, not on every change to the map. */
export function useSystemMissingStatics(systemId: string): string {
  return useMapStore((s) => (s.contentFilter.missingStatics
    ? (cachedIndex(s.map.systems, s.map.connections, s.whSigsBySystem)[systemId] ?? []).join(',')
    : ''));
}
