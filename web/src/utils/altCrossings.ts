import type { MapConnection, MapSystem } from '../types';

export interface AltSpot { charId: number; online: boolean; eveSystemId: number }

export interface AltCrossing {
  charId:          number;
  connId:          string;
  fromMapSystemId: string;
  toMapSystemId:   string;
}

// The account's other characters that moved through a mapped wormhole between
// two position polls: online both times, in two different systems that are
// both on the map and joined by a wormhole link. A move between systems that
// aren't linked (several jumps, a clone jump) is no crossing: better missed
// than logged against the wrong hole. `skip` is a character already tracked
// with its ship (the one this tab follows).
export function altCrossings(
  prev: ReadonlyMap<number, AltSpot>,
  next: ReadonlyMap<number, AltSpot>,
  systems: readonly Pick<MapSystem, 'id' | 'eveSystemId'>[],
  connections: readonly Pick<MapConnection, 'id' | 'sourceId' | 'targetId' | 'connectionType'>[],
  skip: number | null,
): AltCrossing[] {
  const mapIdOf = new Map<number, string>();
  for (const s of systems) if (s.eveSystemId != null && !mapIdOf.has(s.eveSystemId)) mapIdOf.set(s.eveSystemId, s.id);
  const out: AltCrossing[] = [];
  for (const [charId, now] of next) {
    const before = prev.get(charId);
    if (charId === skip || !before || !before.online || !now.online) continue;
    if (before.eveSystemId === now.eveSystemId) continue;
    const from = mapIdOf.get(before.eveSystemId), to = mapIdOf.get(now.eveSystemId);
    if (!from || !to) continue;
    const conn = connections.find((c) => c.connectionType === 'standard'
      && ((c.sourceId === from && c.targetId === to) || (c.sourceId === to && c.targetId === from)));
    if (conn) out.push({ charId, connId: conn.id, fromMapSystemId: from, toMapSystemId: to });
  }
  return out;
}

/** True when any online character is in a different system than last time. */
export function anyAltMoved(prev: ReadonlyMap<number, AltSpot>, next: ReadonlyMap<number, AltSpot>): boolean {
  for (const [charId, now] of next) {
    const before = prev.get(charId);
    if (before && now.online && before.eveSystemId !== now.eveSystemId) return true;
  }
  return false;
}
