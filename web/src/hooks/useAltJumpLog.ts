import { useEffect, useRef } from 'react';
import { useAccountLocations } from './useAccountLocations';
import { useCanTrackJumps } from './useCanEdit';
import { useMapStore } from '../store/mapStore';
import { useAuth } from '../context/AuthContext';
import { recordConnectionJump } from '../utils/recordConnectionJump';
import { altCrossings, anyAltMoved, type AltSpot } from '../utils/altCrossings';
import { noteActivity } from './useIdleLock';

// The account's other characters, as the position poll sees them: an alt
// crossing a mapped wormhole goes in that hole's jump log (the server reads its
// ship), so a multiboxer rolling a hole gets every character's mass, not just
// the one this tab follows. Any of them moving also keeps nexum awake.
// Duplicates (every open tab sees the same poll) are dropped by the server.
export function useAltJumpLog(enabled: boolean): void {
  const { byChar } = useAccountLocations();
  const { user } = useAuth();
  const followedId = useMapStore((s) => s.routeOrigin?.charId ?? null) ?? user?.id ?? null;
  const canEdit = useCanTrackJumps();
  const last = useRef<Map<number, AltSpot>>(new Map());
  const lastMapId = useRef<string | null>(null);

  useEffect(() => {
    const next = new Map<number, AltSpot>();
    for (const c of byChar.values()) next.set(c.charId, { charId: c.charId, online: c.online, eveSystemId: c.eveSystemId });
    const prev = last.current;
    last.current = next;
    if (!enabled) return;
    if (anyAltMoved(prev, next)) noteActivity();
    const { map, trackJumps } = useMapStore.getState();
    // A new map: positions from before it opened are no crossing on it.
    if (lastMapId.current !== map.id) { lastMapId.current = map.id; return; }
    if (!map.id || !trackJumps || map.locked || !canEdit) return;
    for (const x of altCrossings(prev, next, map.systems, map.connections, followedId)) {
      recordConnectionJump({
        mapId: map.id, connId: x.connId, fromMapSystemId: x.fromMapSystemId, toMapSystemId: x.toMapSystemId,
        shipTypeId: null, actingCharId: x.charId, shipFromEsi: true,
      });
    }
  }, [byChar, enabled, canEdit, followedId]);
}
