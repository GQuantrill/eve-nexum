import { useMapStore } from '../store/mapStore';
import { useWormholeTypes, type WormholeSpec } from './useWormholeTypes';
import { linkPasses, reachableFrom, type ShipView } from '../utils/chainReach';
import { effectiveExpiryMs } from '../utils/whLifetime';
import type { MapConnection, MapSystem } from '../types';

// What you can reach (Content filter): the ship-size view (links a hull can't
// use) and the collapse forecast (links due to be gone by then) together.

export interface MapReach {
  /** Links that don't count: the hull can't use them, or they'll be gone. */
  blocked: Set<string>;
  /** Systems reachable from where you are; null when you aren't on this
   *  map's chain (then only the links fade). */
  reach: Set<string> | null;
  /** K-space systems you can reach now but not by the forecast time: the
   *  exits you lose. Empty without a forecast. */
  lostExits: string[];
  /** K-space systems still reachable then. */
  keptExits: string[];
}

const KSPACE = new Set(['HS', 'LS', 'NS']);
const HOUR = 3_600_000;

interface Inputs {
  conns: MapConnection[]; systems: MapSystem[]; at: string | null; ship: ShipView;
  hours: number; minute: number; types: Record<string, WormholeSpec>;
}
let last: { k: Inputs; out: MapReach | null } | null = null;
const same = (a: Inputs, b: Inputs) => a.conns === b.conns && a.systems === b.systems && a.at === b.at
  && a.ship === b.ship && a.hours === b.hours && a.minute === b.minute && a.types === b.types;

/** One answer for every system and link: the inputs are the same for all of
 *  them, so the last one is kept and reused. */
export function mapReach(k: Inputs): MapReach | null {
  if (last && same(last.k, k)) return last.out;
  let out: MapReach | null = null;
  if (k.ship !== 'any' || k.hours > 0) {
    const capOf = (code: string) => k.types[code]?.maxJumpMass;
    const by = k.minute * 60_000 + k.hours * HOUR;
    const shipBlocked = new Set(k.conns.filter((c) => !linkPasses(c, k.ship, capOf)).map((c) => c.id));
    const gone = (c: MapConnection) => {
      if (k.hours <= 0) return false;
      if (c.broken) return true;
      if (c.connectionType !== 'standard') return false; // gates and bridges stay
      const exp = effectiveExpiryMs(c, k.types);
      return exp != null && exp <= by;
    };
    const blocked = new Set(shipBlocked);
    for (const c of k.conns) if (gone(c)) blocked.add(c.id);
    const onChain = !!k.at && k.conns.some((c) => c.sourceId === k.at || c.targetId === k.at);
    const reach = onChain ? reachableFrom(k.at!, k.conns, (id) => !blocked.has(id)) : null;
    let lostExits: string[] = [];
    let keptExits: string[] = [];
    if (reach && k.hours > 0) {
      const now = reachableFrom(k.at!, k.conns, (id) => !shipBlocked.has(id));
      const kspace = k.systems.filter((s) => KSPACE.has(s.systemClass));
      lostExits = kspace.filter((s) => now.has(s.id) && !reach.has(s.id)).map((s) => s.id);
      keptExits = kspace.filter((s) => reach.has(s.id)).map((s) => s.id);
    }
    out = { blocked, reach, lostExits, keptExits };
  }
  last = { k, out };
  return out;
}

/** Null when neither view is on. */
export function useMapReach(): MapReach | null {
  const conns = useMapStore((s) => s.map.connections);
  const systems = useMapStore((s) => s.map.systems);
  const at = useMapStore((s) => s.currentSystemId);
  const ship = useMapStore((s) => s.shipView);
  const hours = useMapStore((s) => s.collapseHours);
  const types = useWormholeTypes();
  // Kept in the store to the minute (MapCanvas ticks it while the forecast is on).
  const minute = useMapStore((s) => s.collapseNow) / 60_000;
  return mapReach({ conns, systems, at, ship, hours, minute, types });
}

/** Whether this system is out of reach under the ship-size view or collapse
 *  forecast (false when neither is on, or you aren't on the chain). A boolean,
 *  so a node re-renders only when its own answer changes. */
export function useSystemOutOfReach(systemId: string): boolean {
  const types = useWormholeTypes();
  return useMapStore((s) => {
    if (s.shipView === 'any' && s.collapseHours <= 0) return false;
    const r = mapReach({
      conns: s.map.connections, systems: s.map.systems, at: s.currentSystemId, ship: s.shipView,
      hours: s.collapseHours, minute: s.collapseNow / 60_000, types,
    });
    return !!r?.reach && !r.reach.has(systemId);
  });
}
