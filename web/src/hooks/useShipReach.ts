import { useMapStore } from '../store/mapStore';
import { useWormholeTypes, type WormholeSpec } from './useWormholeTypes';
import { linkPasses, reachableFrom, type ShipView } from '../utils/chainReach';
import type { MapConnection } from '../types';

export interface ShipReach {
  /** Links the picked hull can't use. */
  blocked: Set<string>;
  /** Systems it can reach from where you are; null when you aren't on this
   *  map (then only the links fade). */
  reach: Set<string> | null;
}

// One answer for every system and link on the map: the inputs are the same
// for all of them, so the last one is kept and reused.
let last: { conns: MapConnection[]; at: string | null; ship: ShipView; types: Record<string, WormholeSpec>; out: ShipReach | null } | null = null;

export function shipReach(conns: MapConnection[], at: string | null, ship: ShipView, types: Record<string, WormholeSpec>): ShipReach | null {
  if (last && last.conns === conns && last.at === at && last.ship === ship && last.types === types) return last.out;
  let out: ShipReach | null = null;
  if (ship !== 'any') {
    const capOf = (code: string) => types[code]?.maxJumpMass;
    const blocked = new Set(conns.filter((c) => !linkPasses(c, ship, capOf)).map((c) => c.id));
    // Only from a system on this map's chain: elsewhere, just the links fade.
    const onChain = !!at && conns.some((c) => c.sourceId === at || c.targetId === at);
    const reach = onChain ? reachableFrom(at!, conns, (id) => !blocked.has(id)) : null;
    out = { blocked, reach };
  }
  last = { conns, at, ship, types, out };
  return out;
}

/** The ship-size view (Content filter): null when it is off. */
export function useShipReach(): ShipReach | null {
  const conns = useMapStore((s) => s.map.connections);
  const at = useMapStore((s) => s.currentSystemId);
  const ship = useMapStore((s) => s.shipView);
  const types = useWormholeTypes();
  return shipReach(conns, at, ship, types);
}
