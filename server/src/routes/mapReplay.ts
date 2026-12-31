// History replay (services/mapReplay.ts): the list of a map's saved frames and
// one frame at a time. Anyone who can open the map can play it back, as with
// its history; people only, not API keys, and not on public share links.
import type { Request, Router } from 'express';
import { db } from '../db.js';
import { authUser } from '../middleware/authContext.js';
import { takeReplayFrame, decodeReplayFrame } from '../services/mapReplay.js';

/** The newest this many frames are listed (a busy month is well under it). */
export const MAX_REPLAY_FRAMES = 5_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Deps { getMapAccess: (mapId: string, req: Request) => Promise<unknown> }

export function registerMapReplay(router: Router, deps: Deps): void {
  async function canRead(req: Request, mapId: string): Promise<boolean> {
    if (!UUID_RE.test(mapId)) return false;
    if (authUser(req).apiScope) return false;
    return !!(await deps.getMapAccess(mapId, req));
  }

  // GET /api/maps/:mapId/replay -> { frames: [{ id, at, systems, connections }] }, oldest first.
  router.get('/:mapId/replay', async (req, res) => {
    const { mapId } = req.params;
    if (!(await canRead(req, mapId))) { res.status(404).json({ error: 'Map not found' }); return; }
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

  // GET /api/maps/:mapId/replay/:frameId -> { at, s, c } (see ReplayFrame).
  router.get('/:mapId/replay/:frameId', async (req, res) => {
    const { mapId, frameId } = req.params;
    if (!/^[0-9]{1,18}$/.test(frameId) || !(await canRead(req, mapId))) { res.status(404).json({ error: 'Not found' }); return; }
    const { rows: [f] } = await db.query<{ at: Date; data: Buffer }>(
      `SELECT taken_at AS at, data FROM map_replay WHERE id = $1 AND map_id = $2`, [frameId, mapId]);
    if (!f) { res.status(404).json({ error: 'Not found' }); return; }
    // A frame never changes once saved.
    res.set('Cache-Control', 'private, max-age=86400, immutable');
    res.json({ at: f.at.toISOString(), ...decodeReplayFrame(f.data) });
  });
}
