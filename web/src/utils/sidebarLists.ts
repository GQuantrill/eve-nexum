// The sidebar's chain lists (Chain to-do, What dies next): pure, so the tests
// and the sidebar agree. Built from what the map already has: missing statics
// (utils/missingStatics.ts), last scan times (utils/scanAge.ts) and hole
// lifetimes (utils/whLifetime.ts).
import type { MapConnection, MapSystem } from '../types';
import { reachableFrom } from './chainReach';
import { RECENT_MS } from './scanAge';

type Link = Pick<MapConnection, 'id' | 'sourceId' | 'targetId' | 'broken'>;

/** Jumps along the map's links from `start` to every system it reaches
 *  (broken links don't count). Empty without a start. */
export function hopsFrom(start: string | null, links: readonly Link[]): Map<string, number> {
  const out = new Map<string, number>();
  if (!start) return out;
  const adj = new Map<string, string[]>();
  for (const l of links) {
    if (l.broken) continue;
    (adj.get(l.sourceId) ?? adj.set(l.sourceId, []).get(l.sourceId)!).push(l.targetId);
    (adj.get(l.targetId) ?? adj.set(l.targetId, []).get(l.targetId)!).push(l.sourceId);
  }
  out.set(start, 0);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i];
    for (const next of adj.get(at) ?? []) {
      if (!out.has(next)) { out.set(next, out.get(at)! + 1); queue.push(next); }
    }
  }
  return out;
}

/** Wormhole space, where a scan goes stale: k-space is passed through. */
const JSPACE = new Set(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C13', 'Thera', 'Drifter']);

export interface TodoRow {
  systemId: string;
  /** Statics nobody has found yet. */
  statics: string[];
  /** Signatures in the system with no type yet. */
  unscanned: number;
  /** J-space not scanned in 12 hours (null age: never). */
  stale: boolean;
  lastScan: number | null;
  /** Holes from here with no type set. */
  untyped: number;
  /** Jumps from you; null when you aren't on its part of the chain. */
  hops: number | null;
}

export interface TodoInputs {
  systems: readonly Pick<MapSystem, 'id' | 'name' | 'alias' | 'systemClass'>[];
  links: readonly (Link & Pick<MapConnection, 'type' | 'connectionType'>)[];
  missing: Record<string, string[]>;
  lastScan: Record<string, number>;
  scan: Record<string, { total: number; scanned: number }>;
  at: string | null;
  now: number;
}

/** What's left to do on the chain, nearest first. */
export function chainTodo(k: TodoInputs): TodoRow[] {
  const hops = hopsFrom(k.at, k.links);
  const untyped = new Map<string, number>();
  for (const l of k.links) {
    if (l.broken || l.connectionType !== 'standard' || l.type) continue;
    untyped.set(l.sourceId, (untyped.get(l.sourceId) ?? 0) + 1);
  }
  const rows: TodoRow[] = [];
  for (const s of k.systems) {
    if (s.systemClass === 'unknown') continue;
    const last = k.lastScan[s.id] ?? null;
    const sc = k.scan[s.id];
    const row: TodoRow = {
      systemId: s.id,
      statics: k.missing[s.id] ?? [],
      unscanned: sc ? Math.max(0, sc.total - sc.scanned) : 0,
      stale: JSPACE.has(s.systemClass) && (last == null || k.now - last >= RECENT_MS),
      lastScan: last,
      untyped: untyped.get(s.id) ?? 0,
      hops: hops.get(s.id) ?? null,
    };
    if (row.statics.length || row.unscanned || row.stale || row.untyped) rows.push(row);
  }
  const name = new Map(k.systems.map((s) => [s.id, (s.alias || s.name).toLowerCase()]));
  return rows.sort((a, b) => (a.hops ?? Infinity) - (b.hops ?? Infinity)
    || name.get(a.systemId)!.localeCompare(name.get(b.systemId)!));
}

export interface DyingRow {
  connId: string;
  /** The end nearer to you (or the source), and the far one. */
  near: string;
  far: string;
  /** When it's expected to close, ms; null when its life is unknown. */
  expiresAt: number | null;
  massStatus: MapConnection['massStatus'];
  /** Systems you'd be cut off from without it (0 when you aren't on the chain). */
  lost: number;
}

export interface DyingInputs {
  links: readonly (Link & Pick<MapConnection, 'connectionType' | 'massStatus'>)[];
  expiryOf: (id: string) => number | null;
  at: string | null;
  /** At most this many rows. */
  limit: number;
}

const MASS_RANK: Record<string, number> = { critical: 0, destabilized: 1 };

/** Every live wormhole, the one due to close first at the top; then the ones
 *  with an unknown life, by how far their mass has gone. */
export function dyingNext(k: DyingInputs): DyingRow[] {
  const holes = k.links.filter((l) => !l.broken && l.connectionType === 'standard');
  const hops = hopsFrom(k.at, k.links);
  const onChain = !!k.at && hops.size > 1;
  const broken = new Set(k.links.filter((l) => l.broken).map((l) => l.id));
  const now = onChain ? reachableFrom(k.at!, k.links, (id) => !broken.has(id)) : null;
  const sorted = holes
    .map((l) => ({ l, exp: k.expiryOf(l.id) }))
    .sort((a, b) => (a.exp ?? Infinity) - (b.exp ?? Infinity)
      || (MASS_RANK[a.l.massStatus ?? ''] ?? 9) - (MASS_RANK[b.l.massStatus ?? ''] ?? 9))
    .slice(0, k.limit);
  return sorted.map(({ l, exp }) => {
    const a = hops.get(l.sourceId);
    const b = hops.get(l.targetId);
    const nearIsSource = a == null ? b == null : b == null || a <= b;
    let lost = 0;
    if (now && now.has(l.sourceId)) {
      const without = reachableFrom(k.at!, k.links, (id) => id !== l.id && !broken.has(id));
      lost = now.size - without.size;
    }
    return {
      connId: l.id,
      near: nearIsSource ? l.sourceId : l.targetId,
      far: nearIsSource ? l.targetId : l.sourceId,
      expiresAt: exp,
      massStatus: l.massStatus,
      lost,
    };
  });
}
