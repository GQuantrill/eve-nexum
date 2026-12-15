import { db } from '../db.js';
import { createLogger } from '../utils/logger.js';
import { publishToMap } from './mapEvents.js';

// Signatures nobody has seen for N days go (a per-map setting, off unless an
// owner or admin turns it on). Sites and unscanned signatures otherwise stay
// until someone pastes a fresh scan with overwrite on, or deletes them, so a
// system no one rescans keeps months-old rows. "Seen" is the signature's
// updated_at, which any edit and every paste that still lists it refreshes
// (POST .../signatures/seen). A signature a connection is built on is left to
// the connection's own lifetime handling, and the Thera/Turnur copy rows to
// their own cleanup. Runs on the connection-lifetime sweep's cadence.

const log = createLogger('sigAgeSweep');

export const SIG_MAX_AGE_DAYS_MAX = 60;

export async function sweepSigAge(): Promise<void> {
  let rows: { id: string; mapId: string; systemId: string }[];
  try {
    ({ rows } = await db.query<{ id: string; mapId: string; systemId: string }>(
      `SELECT s.id, sys.map_id AS "mapId", s.system_id AS "systemId"
         FROM map_signatures s
         JOIN map_systems sys ON sys.id = s.system_id
         JOIN maps m ON m.id = sys.map_id
        WHERE m.sig_max_age_days IS NOT NULL
          AND GREATEST(s.updated_at, s.created_at) < NOW() - make_interval(days => m.sig_max_age_days)
          AND s.scout_connection_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM map_connections c
                           WHERE c.source_signature_id = s.id OR c.target_signature_id = s.id)`));
  } catch (err) {
    log.warn(`candidate query failed: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  if (!rows.length) return;

  const byMap = new Map<string, typeof rows>();
  for (const r of rows) { const l = byMap.get(r.mapId); if (l) l.push(r); else byMap.set(r.mapId, [r]); }
  for (const [mapId, sigs] of byMap) {
    try {
      // Re-checked in the delete: someone may have pasted or linked one since.
      const { rows: gone } = await db.query<{ systemId: string }>(
        `DELETE FROM map_signatures s
          USING map_systems sys, maps m
          WHERE s.id = ANY($1::uuid[]) AND sys.id = s.system_id AND m.id = sys.map_id AND m.id = $2
            AND m.sig_max_age_days IS NOT NULL
            AND GREATEST(s.updated_at, s.created_at) < NOW() - make_interval(days => m.sig_max_age_days)
            AND NOT EXISTS (SELECT 1 FROM map_connections c
                             WHERE c.source_signature_id = s.id OR c.target_signature_id = s.id)
          RETURNING s.system_id AS "systemId"`,
        [sigs.map((s) => s.id), mapId]);
      if (!gone.length) continue;
      await db.query(`UPDATE maps SET updated_at = NOW() WHERE id = $1`, [mapId]).catch(() => {});
      for (const systemId of new Set(gone.map((g) => g.systemId))) {
        publishToMap(mapId, { type: 'sig.changed', actor: null, systemId });
      }
      log.info(`map ${mapId}: removed ${gone.length} signature(s) not seen within the map's limit`);
    } catch (err) {
      log.warn(`map ${mapId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
