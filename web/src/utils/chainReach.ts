// The chain as a graph (map-tools-design.md): which links a ship can use, and
// what it can reach from a system through them. Pure, so the map, the fleet
// check and the collapse forecast all agree.
import type { MapConnection } from '../types';
import { WH_JUMP_MASS } from './wormholeSize';

/** A hull, by what it can fit through. 'any' = no ship view. */
export type ShipView = 'any' | 'small' | 'medium' | 'large' | 'freighter' | 'capital';
export const SHIP_VIEWS: ShipView[] = ['any', 'small', 'medium', 'large', 'freighter', 'capital'];

const SIZE_RANK: Record<string, number> = { small: 0, medium: 1, large: 2, xl: 3 };
const NEED: Record<Exclude<ShipView, 'any'>, number> = { small: 0, medium: 1, large: 2, freighter: 3, capital: 3 };

type Link = Pick<MapConnection, 'connectionType' | 'size' | 'type' | 'broken'>;

/**
 * Whether a ship of this hull can use the link. `maxJumpMassOf` gives a hole
 * type's per-jump cap when it is known (a capital needs a capital-sized hole;
 * an unknown type, a K162 say, is taken at its size).
 */
export function linkPasses(link: Link, ship: ShipView, maxJumpMassOf?: (code: string) => number | undefined): boolean {
  if (ship === 'any') return true;
  if (link.broken) return false;
  switch (link.connectionType) {
    // Stargates and jump bridges take anything but capitals.
    case 'gate':
    case 'jumpgate':
      return ship !== 'capital';
    // A cyno link is a jump drive's: capitals and jump freighters.
    case 'cyno':
      return ship === 'capital' || ship === 'freighter';
    default: {
      const rank = SIZE_RANK[link.size] ?? SIZE_RANK.large;
      if (rank < NEED[ship]) return false;
      if (ship === 'capital' && link.type) {
        const cap = maxJumpMassOf?.(link.type.toUpperCase());
        if (cap && cap < WH_JUMP_MASS.capital) return false;
      }
      return true;
    }
  }
}

/** Every system reachable from `start` through the links `passes` allows
 *  (links go both ways). Includes `start`. */
export function reachableFrom(
  start: string,
  links: readonly Pick<MapConnection, 'id' | 'sourceId' | 'targetId'>[],
  passes: (id: string) => boolean,
): Set<string> {
  const adj = new Map<string, string[]>();
  for (const l of links) {
    if (!passes(l.id)) continue;
    (adj.get(l.sourceId) ?? adj.set(l.sourceId, []).get(l.sourceId)!).push(l.targetId);
    (adj.get(l.targetId) ?? adj.set(l.targetId, []).get(l.targetId)!).push(l.sourceId);
  }
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    for (const next of adj.get(queue.pop()!) ?? []) {
      if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
  return seen;
}
