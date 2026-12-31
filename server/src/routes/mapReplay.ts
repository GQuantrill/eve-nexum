// History replay (services/mapReplay.ts): the list of a map's saved frames and
// one frame at a time. The same people as the map's history (its owner, and
// the admins of a corp/alliance map): a replay shows the map as it was before
// someone was let in, so a member or a pilot it was shared with doesn't get
// it. People only, not API keys, and not on public share links.
import type { Request, Response, Router } from 'express';
import { db } from '../db.js';
import { authUser } from '../middleware/authContext.js';
import { takeReplayFrame, decodeReplayFrame, MAX_FRAMES_PER_MAP } from '../services/mapReplay.js';

/** The newest this many frames are listed: all a map keeps. */
const MAX_REPLAY_FRAMES = MAX_FRAMES_PER_MAP;
/** Frames one request may ask for. */
export const REPLAY_BATCH = 20;
const BATCH = REPLAY_BATCH;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Deps {
  /** routes/maps.ts requireMapAdmin(..., 'audit'): answers 404/403 itself when refused. */
  requireHistoryAccess: (res: Response, mapId: string, req: Request) => Promise<unknown>;
}

export function registerMapReplay(router: Router, deps: Deps): void {
  async function canRead(req: Request, res: Response, mapId: string): Promise<boolean> {
    if (!UUID_RE.test(mapId) || authUser(req).apiScope) { res.status(404).json({ error: 'Map not found' }); return false; }
    return !!(await deps.requireHistoryAccess(res, mapId, req));
  }

  // GET /api/maps/:mapId/replay -> { frames: [{ id, at, systems, connections }] }, oldest first.
  router.get('/:mapId/replay', async (req, res) => {
    const { mapId } = req.params;
    if (!(await canRead(req, res, mapId))) return;
    const list = () => db.query<{ id: string; at: Date; systems: number; connections: number }>(
      `SELECT id::text, taken_at AS at, systems, connections FROM (
         SELECT id, taken_at, systems, connections FROM map_replay
          WHERE map_id = $1 ORDER BY taken_at DESC LIMIT ${MAX_REPLAY_FRAMES}) f
        ORDER BY taken_at`, [mapId]);
    let { rows } = await list();
    // Nothing saved yet (a map nobody has changed since replay came in): start now.
    if (rows.length === 0 && await takeReplayFrame(mapId)) ({ rows } = await list());
    res.json({ frames: rows.map((r) => ({ id: r.id, at: r.at.toISOString(), systems: r.systems, connections: r.connections })) });
  });

  // GET /api/maps/:mapId/replay/:frameIds -> { frames: { [id]: { at, s, c } } }
  // (see ReplayFrame). Up to BATCH ids, comma-separated, so playing back is a
  // request per batch rather than per frame. Ids not on this map are left out.
  router.get('/:mapId/replay/:frameIds', async (req, res) => {
    const { mapId, frameIds } = req.params;
    const ids = frameIds.split(',');
    if (ids.length > BATCH || !ids.every((id) => /^[0-9]{1,18}$/.test(id))) { res.status(400).json({ error: 'Bad frame ids' }); return; }
    if (!(await canRead(req, res, mapId))) return;
    const { rows } = await db.query<{ id: string; at: Date; data: Buffer }>(
      `SELECT id::text, taken_at AS at, data FROM map_replay WHERE id = ANY($1::bigint[]) AND map_id = $2`, [ids, mapId]);
    // Frames never change once saved.
    res.set('Cache-Control', 'private, max-age=86400, immutable');
    res.json({ frames: Object.fromEntries(rows.map((f) => [f.id, { at: f.at.toISOString(), ...decodeReplayFrame(f.data) }])) });
  });
}
