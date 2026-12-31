// Missing statics (map-tools-design.md, tool 4): the statics of each system on
// the map that nobody has found yet, so the chain doubles as a scanning list.
// A static counts as found when the system has a scanned wormhole signature
// of that type, or a connection of that type starts there.
import type { MapConnection, MapSystem } from '../types';
import type { WhSig } from './undivedWormholes';

type Sys = Pick<MapSystem, 'id' | 'statics'>;
type Link = Pick<MapConnection, 'sourceId' | 'targetId' | 'type'>;

/** This system's statics nobody has found. */
export function missingStaticsFor(sys: Sys, links: readonly Link[], sigs: readonly WhSig[] | undefined, staticsOf: (id: string) => string[]): string[] {
  if (!sys.statics?.length) return [];
  const found = new Set<string>();
  for (const s of sigs ?? []) if (s.whType) found.add(s.whType.toUpperCase());
  for (const l of links) {
    const code = l.type?.toUpperCase();
    if (!code || code === 'K162') continue;
    // A hole's code belongs to the side it opens from. Drawn the other way
    // round, it is still ours unless the far system has the same static.
    if (l.sourceId === sys.id) found.add(code);
    else if (l.targetId === sys.id && !staticsOf(l.sourceId).includes(code)) found.add(code);
  }
  return sys.statics.filter((c) => !found.has(c.toUpperCase()));
}

/** Every system on the map with a static not found yet, by system id. */
export function missingStaticsIndex(
  systems: readonly Sys[],
  links: readonly Link[],
  whSigsBySystem: Record<string, WhSig[]>,
): Record<string, string[]> {
  const statics = new Map(systems.map((s) => [s.id, s.statics ?? []]));
  const staticsOf = (id: string) => statics.get(id) ?? [];
  const bySystem = new Map<string, Link[]>();
  for (const l of links) {
    (bySystem.get(l.sourceId) ?? bySystem.set(l.sourceId, []).get(l.sourceId)!).push(l);
    if (l.targetId !== l.sourceId) (bySystem.get(l.targetId) ?? bySystem.set(l.targetId, []).get(l.targetId)!).push(l);
  }
  const out: Record<string, string[]> = {};
  for (const s of systems) {
    const missing = missingStaticsFor(s, bySystem.get(s.id) ?? [], whSigsBySystem[s.id], staticsOf);
    if (missing.length) out[s.id] = missing;
  }
  return out;
}
