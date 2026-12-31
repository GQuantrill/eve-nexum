// Fleet transit check (map-tools-design.md, tool 2): can this fleet get from A
// to B through the chain? Each wormhole on the way has a per-jump cap (no ship
// in the fleet may be heavier) and mass left (the whole fleet goes through,
// twice for a round trip). Pure: the window, the map highlight and the tests
// share it.
import type { MapConnection } from '../types';

export interface FleetShip { id: string; name: string; kg: number; count: number }

/** What a hole spec says, when the type is known. */
export interface HoleSpec { totalMass: number; maxJumpMass: number }

/** Per-jump caps by the size the map shows, when the type isn't known (a
 *  K162). The low end of each size, so the check errs on the safe side. */
const SIZE_CAP: Record<string, number> = {
  small: 5_000_000, medium: 62_000_000, large: 375_000_000, xl: 1_000_000_000,
};

/** A hole's real total is its listed total within this share either way. */
const VARIANCE = 0.1;

/** Share of the real total left, by the mass state a scout reported. */
const LEFT_BY_STATUS: Record<string, [number, number]> = {
  stable: [0.5, 1], moreThan50: [0.5, 1], destabilized: [0.1, 0.5], critical: [0, 0.1],
};

export interface HoleMass {
  /** Heaviest ship that fits through, kg. */
  perJump: number;
  /** Whether perJump comes from the hole's type (else from the size shown). */
  typeKnown: boolean;
  /** Mass left, kg: more than lo, at most hi. Null when the type is unknown. */
  left: { lo: number; hi: number } | null;
  /** The real total's lower end (for "will it crit"), when known. */
  totalLo: number | null;
}

type Link = Pick<MapConnection, 'connectionType' | 'size' | 'type' | 'massStatus' | 'massUsed' | 'broken'>;

export function holeMass(link: Link, specOf: (code: string) => HoleSpec | undefined): HoleMass {
  const code = link.type?.toUpperCase();
  const spec = code && code !== 'K162' ? specOf(code) : undefined;
  const perJump = spec?.maxJumpMass || SIZE_CAP[link.size] || SIZE_CAP.large;
  if (!spec?.totalMass) return { perJump, typeKnown: !!spec?.maxJumpMass, left: null, totalLo: null };
  const tLo = spec.totalMass * (1 - VARIANCE);
  const tHi = spec.totalMass * (1 + VARIANCE);
  const [fLo, fHi] = LEFT_BY_STATUS[link.massStatus ?? 'stable'] ?? LEFT_BY_STATUS.stable;
  const used = Math.max(0, link.massUsed || 0);
  // The state a scout saw sets the range. Mass logged through went through
  // for certain, so it lowers both ends: the state may predate it. It is only
  // what somebody logged (jumps go unlogged), so it never raises the bottom.
  const hi = Math.min(fHi * tHi, tHi - used);
  const lo = Math.min(fLo * tLo, tLo - used, hi);
  return { perJump, typeKnown: true, left: { lo: Math.max(0, lo), hi: Math.max(0, hi) }, totalLo: tLo };
}

/** How a hop goes for the fleet, best first. */
export type HopVerdict = 'gate' | 'ok' | 'crits' | 'unknown' | 'risky' | 'no' | 'tooBig';
const RANK: Record<HopVerdict, number> = { gate: 0, ok: 0, crits: 1, unknown: 2, risky: 3, no: 4, tooBig: 5 };
/** Route cost of a hop: prefer a few more jumps over a hole that may not hold. */
const COST: Record<HopVerdict, number> = { gate: 1, ok: 1, crits: 2, unknown: 3, risky: 8, no: 60, tooBig: Infinity };

export function worse(a: HopVerdict, b: HopVerdict): HopVerdict { return RANK[a] >= RANK[b] ? a : b; }

export interface FleetLoad {
  /** The heaviest single ship, kg. */
  heaviest: number;
  /** Every ship once, kg; twice for a round trip. */
  total: number;
}

export function fleetLoad(ships: readonly FleetShip[], roundTrip: boolean): FleetLoad {
  let heaviest = 0;
  let total = 0;
  for (const s of ships) {
    if (s.count <= 0 || s.kg <= 0) continue;
    heaviest = Math.max(heaviest, s.kg);
    total += s.kg * s.count;
  }
  return { heaviest, total: roundTrip ? total * 2 : total };
}

export function hopVerdict(link: Link, load: FleetLoad, specOf: (code: string) => HoleSpec | undefined): { verdict: HopVerdict; hole: HoleMass | null } {
  if (link.broken || link.connectionType === 'cyno') return { verdict: 'tooBig', hole: null };
  if (link.connectionType === 'gate' || link.connectionType === 'jumpgate') return { verdict: 'gate', hole: null };
  const hole = holeMass(link, specOf);
  if (load.heaviest > hole.perJump) return { verdict: 'tooBig', hole };
  if (!hole.left) return { verdict: 'unknown', hole };
  if (load.total > hole.left.hi) return { verdict: 'no', hole };
  if (load.total > hole.left.lo) return { verdict: 'risky', hole };
  // Goes through, but leaves under a tenth of the hole: it will show crit.
  if (hole.totalLo != null && hole.left.lo - load.total < hole.totalLo * 0.1) return { verdict: 'crits', hole };
  return { verdict: 'ok', hole };
}

export interface TransitHop {
  connectionId: string;
  from: string;
  to: string;
  verdict: HopVerdict;
  hole: HoleMass | null;
}

export interface Transit {
  hops: TransitHop[];
  /** The worst hop on the way. */
  verdict: HopVerdict;
}

/**
 * The best route from `from` to `to` for this fleet: fewest jumps, but a few
 * more jumps beat a hole that may not hold. Null when no route lets every ship
 * through (or the two aren't linked at all).
 */
export function planTransit(
  links: readonly (Link & Pick<MapConnection, 'id' | 'sourceId' | 'targetId'>)[],
  from: string,
  to: string,
  load: FleetLoad,
  specOf: (code: string) => HoleSpec | undefined,
): Transit | null {
  if (from === to) return { hops: [], verdict: 'ok' };
  const adj = new Map<string, { next: string; link: (typeof links)[number]; verdict: HopVerdict; hole: HoleMass | null }[]>();
  for (const l of links) {
    const { verdict, hole } = hopVerdict(l, load, specOf);
    if (verdict === 'tooBig') continue;
    (adj.get(l.sourceId) ?? adj.set(l.sourceId, []).get(l.sourceId)!).push({ next: l.targetId, link: l, verdict, hole });
    (adj.get(l.targetId) ?? adj.set(l.targetId, []).get(l.targetId)!).push({ next: l.sourceId, link: l, verdict, hole });
  }
  // Dijkstra; chains are small, so a plain scan for the nearest is plenty.
  const dist = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, TransitHop>();
  const done = new Set<string>();
  for (;;) {
    let at: string | null = null;
    let best = Infinity;
    for (const [k, d] of dist) if (!done.has(k) && d < best) { best = d; at = k; }
    if (at == null) return null;
    if (at === to) break;
    done.add(at);
    for (const e of adj.get(at) ?? []) {
      const d = best + COST[e.verdict];
      if (d < (dist.get(e.next) ?? Infinity)) {
        dist.set(e.next, d);
        prev.set(e.next, { connectionId: e.link.id, from: at, to: e.next, verdict: e.verdict, hole: e.hole });
      }
    }
  }
  const hops: TransitHop[] = [];
  for (let at = to; at !== from;) {
    const h = prev.get(at)!;
    hops.unshift(h);
    at = h.from;
  }
  return { hops, verdict: hops.reduce<HopVerdict>((v, h) => worse(v, h.verdict), 'ok') };
}
