import { db } from '../db.js';
import { createLogger } from '../utils/logger.js';
import { publishToMap } from './mapEvents.js';
import { trashSystem } from './mapTrash.js';

// Gate links far from home expire (a per-map setting, off unless an owner or
// admin turns it on). Wormholes die on their own clock; gate connections never
// do, so the K-space trail a fleet flies piles up. A map can say: a gate link
// whose nearer end is `jumps` or more hops from home, unused for `hours`,
// goes; a system that leaves with nothing else on it goes too, unless it is
// home, locked or kept. Runs on the connection-lifetime sweep's cadence.

const log = createLogger('gateExpiry');

export interface ExpirySystem { id: string; isHome: boolean; locked: boolean; keep: boolean }
export interface ExpiryConnection { id: string; sourceId: string; targetId: string; type: string; lastUsed: number }

/** The pure part: which gate links expire, and which systems go with them. */
export function gateExpiryPlan(
  systems: ExpirySystem[], connections: ExpiryConnection[], jumps: number, hours: number, now: number,
): { connIds: string[]; systemIds: string[] } {
  const homes = systems.filter((s) => s.isHome).map((s) => s.id);
  if (!homes.length) return { connIds: [], systemIds: [] }; // nothing to measure from
  const adj = new Map<string, string[]>(systems.map((s) => [s.id, []]));
  for (const c of connections) {
    if (!adj.has(c.sourceId) || !adj.has(c.targetId)) continue;
    adj.get(c.sourceId)!.push(c.targetId);
    adj.get(c.targetId)!.push(c.sourceId);
  }
  // Hops from the nearest home, over every link on the map.
  const hops = new Map<string, number>(homes.map((id) => [id, 0]));
  const queue = [...homes];
  for (let q = 0; q < queue.length; q++) {
    for (const nb of adj.get(queue[q])!) {
      if (hops.has(nb)) continue;
      hops.set(nb, hops.get(queue[q])! + 1);
      queue.push(nb);
    }
  }
  const cutoff = now - hours * 3_600_000;
  const gone = new Set<string>();
  for (const c of connections) {
    if (c.type !== 'gate' || c.lastUsed > cutoff) continue;
    // Out of reach of home counts as far.
    const near = Math.min(hops.get(c.sourceId) ?? Infinity, hops.get(c.targetId) ?? Infinity);
    if (near >= jumps) gone.add(c.id);
  }
  if (!gone.size) return { connIds: [], systemIds: [] };
  // Systems those links leave with nothing.
  const left = new Map<string, number>();
  for (const c of connections) {
    if (gone.has(c.id)) continue;
    left.set(c.sourceId, (left.get(c.sourceId) ?? 0) + 1);
    left.set(c.targetId, (left.get(c.targetId) ?? 0) + 1);
  }
  const touched = new Set(connections.filter((c) => gone.has(c.id)).flatMap((c) => [c.sourceId, c.targetId]));
  const systemIds = systems
    .filter((s) => touched.has(s.id) && !left.get(s.id) && !s.isHome && !s.locked && !s.keep)
    .map((s) => s.id);
  return { connIds: [...gone], systemIds };
}

/** One pass over every map that has gate expiry on. */
export async function sweepGateExpiry(): Promise<void> {
  let maps: { id: string; jumps: number; hours: number }[];
  try {
    ({ rows: maps } = await db.query<{ id: string; jumps: number; hours: number }>(
      `SELECT id, gate_expire_jumps AS jumps, gate_expire_hours AS hours
         FROM maps WHERE gate_expire_jumps IS NOT NULL AND gate_expire_hours IS NOT NULL`));
  } catch (err) {
    log.warn(`map query failed: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  for (const m of maps) {
    try { await expireMap(m.id, m.jumps, m.hours); }
    catch (err) { log.warn(`map ${m.id}: ${err instanceof Error ? err.message : String(err)}`); }
  }
}

async function expireMap(mapId: string, jumps: number, hours: number): Promise<void> {
  const [sysQ, connQ] = await Promise.all([
    db.query<ExpirySystem>(
      `SELECT id, is_home AS "isHome", locked, keep FROM map_systems WHERE map_id = $1`, [mapId]),
    db.query<{ id: string; sourceId: string; targetId: string; type: string; lastUsed: Date }>(
      `SELECT c.id, c.source_id AS "sourceId", c.target_id AS "targetId", c.connection_type AS type,
              GREATEST(c.created_at, c.last_used_at, (SELECT MAX(j.jumped_at) FROM map_connection_jumps j WHERE j.connection_id = c.id)) AS "lastUsed"
         FROM map_connections c WHERE c.map_id = $1 AND c.broken = FALSE`, [mapId]),
  ]);
  const plan = gateExpiryPlan(sysQ.rows,
    connQ.rows.map((c) => ({ ...c, lastUsed: new Date(c.lastUsed).getTime() })), jumps, hours, Date.now());
  if (!plan.connIds.length) return;

  const client = await db.connect();
  let systemIds: string[] = [];
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM map_connections WHERE map_id = $1 AND id = ANY($2::uuid[])`, [mapId, plan.connIds]);
    // Re-checked inside the transaction: someone may have linked or locked
    // one since it was read.
    if (plan.systemIds.length) {
      const { rows } = await client.query<{ id: string }>(
        `SELECT s.id FROM map_systems s
          WHERE s.map_id = $1 AND s.id = ANY($2::uuid[])
            AND NOT s.is_home AND NOT s.locked AND NOT s.keep
            AND NOT EXISTS (SELECT 1 FROM map_connections c WHERE c.source_id = s.id OR c.target_id = s.id)`,
        [mapId, plan.systemIds]);
      systemIds = rows.map((r) => r.id);
      // Into the map's trash like a hand delete, so it can be brought back.
      for (const id of systemIds) await trashSystem(client, mapId, id, null);
      if (systemIds.length) await client.query(`DELETE FROM map_systems WHERE map_id = $1 AND id = ANY($2::uuid[])`, [mapId, systemIds]);
    }
    await client.query(`UPDATE maps SET updated_at = NOW() WHERE id = $1`, [mapId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  for (const id of plan.connIds) publishToMap(mapId, { type: 'connection.remove', actor: null, id });
  for (const id of systemIds) publishToMap(mapId, { type: 'system.remove', actor: null, id });
  log.info(`map ${mapId}: expired ${plan.connIds.length} gate link(s), ${systemIds.length} system(s)`);
}
