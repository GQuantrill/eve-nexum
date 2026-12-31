import crypto from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { db } from '../db.js';
import { createLogger } from '../utils/logger.js';

// History replay (map-tools-design.md, tool 7): what a map's chain looked like
// at a time in the last 30 days. Every change to a map's systems or links goes
// out through publishToMap (services/mapEvents.ts), whoever or whatever made
// it (a pilot, a jump, an API key, the server's own sweeps), and marks the map
// here. A minute later at most, the map's systems, their places and its links
// are saved as one gzipped frame, if they differ from the last one. Frames are
// whole (not changes), so a missed mark only means a frame comes a bit later.

const log = createLogger('mapReplay');

export const REPLAY_RETENTION_DAYS = 30;
/** One frame a map a minute at most; a drag or a run of jumps is one frame. */
const MIN_GAP_MS = 60_000;
const TICK_MS = 15_000;
/** Frames taken a tick, so a burst across many maps is spread out. */
const PER_TICK = 25;
/** Places are kept to this grid, so a nudge of a few pixels isn't a new frame. */
const GRID = 10;
/** The most frames a map keeps (the newest); also what the list serves. */
export const MAX_FRAMES_PER_MAP = 5_000;
/** Past a day old, one frame per this many minutes is kept (the last of each). */
const THIN_AFTER_HOURS = 24;
const THIN_TO_MINUTES = 15;

/** The event types that change what a frame holds. */
const MARKS = new Set([
  'system.add', 'system.remove', 'system.update',
  'connection.add', 'connection.remove', 'connection.update', 'connection.eol',
  'map.resync',
]);

const dirty = new Set<string>();
const lastTaken = new Map<string, number>();
const lastHash = new Map<string, string>();

/** Called by publishToMap for every event; cheap for the ones that don't count. */
export function markReplay(mapId: string, type: string): void {
  if (MARKS.has(type)) dirty.add(mapId);
}

/** A system in a frame: id, EVE id, name, alias, class, x, y, home. */
export type ReplaySystem = [string, number | null, string, string | null, string, number, number, boolean];
/** A link in a frame: from, to, kind (wormhole/stargate/...), mass, life, size, hole type, broken. */
export type ReplayConnection = [string, string, string, string | null, string | null, string | null, string | null, boolean];
export interface ReplayFrame { v: 1; s: ReplaySystem[]; c: ReplayConnection[] }

async function readFrame(mapId: string): Promise<ReplayFrame> {
  const [sys, conns] = await Promise.all([
    db.query<{ id: string; eve: number | null; name: string; alias: string | null; cls: string; x: number; y: number; home: boolean }>(
      `SELECT id, eve_system_id AS eve, name, alias, system_class AS cls, position_x AS x, position_y AS y, is_home AS home
         FROM map_systems WHERE map_id = $1 ORDER BY id`, [mapId]),
    db.query<{ s: string; t: string; kind: string; mass: string | null; life: string | null; size: string | null; wh: string | null; broken: boolean }>(
      `SELECT source_id AS s, target_id AS t, connection_type AS kind, mass_status AS mass, time_status AS life,
              size, wh_type AS wh, broken
         FROM map_connections WHERE map_id = $1 ORDER BY id`, [mapId]),
  ]);
  const snap = (n: number) => Math.round(n / GRID) * GRID;
  return {
    v: 1,
    s: sys.rows.map((r) => [r.id, r.eve, r.name, r.alias || null, r.cls, snap(r.x), snap(r.y), r.home]),
    c: conns.rows.map((r) => [r.s, r.t, r.kind, r.mass, r.life, r.size || null, r.wh, r.broken]),
  };
}

/** Save a frame of the map now if it differs from the last. True when one was saved. */
export async function takeReplayFrame(mapId: string): Promise<boolean> {
  const frame = await readFrame(mapId);
  const json = JSON.stringify(frame);
  const hash = crypto.createHash('sha1').update(json).digest('hex');
  let prev = lastHash.get(mapId);
  if (prev === undefined) {
    const { rows } = await db.query<{ hash: string }>(
      `SELECT hash FROM map_replay WHERE map_id = $1 ORDER BY taken_at DESC LIMIT 1`, [mapId]);
    prev = rows[0]?.hash ?? '';
  }
  if (prev === hash) { lastHash.set(mapId, hash); return false; }
  // The map may have gone since it was marked; the foreign key would refuse it.
  const { rowCount } = await db.query(
    `INSERT INTO map_replay (map_id, hash, systems, connections, data)
     SELECT $1, $2, $3, $4, $5 WHERE EXISTS (SELECT 1 FROM maps WHERE id = $1)`,
    [mapId, hash, frame.s.length, frame.c.length, gzipSync(json)]);
  lastHash.set(mapId, hash);
  const saved = (rowCount ?? 0) > 0;
  // Hard cap, so a map changed on purpose every minute can't grow without end.
  if (saved) {
    await db.query(
      `DELETE FROM map_replay WHERE id IN (
         SELECT id FROM map_replay WHERE map_id = $1 ORDER BY taken_at DESC OFFSET ${MAX_FRAMES_PER_MAP})`, [mapId]);
  }
  return saved;
}

export function decodeReplayFrame(data: Buffer): ReplayFrame {
  return JSON.parse(gunzipSync(data).toString('utf8')) as ReplayFrame;
}

/** One pass: frames for the marked maps whose last frame is old enough. */
export async function replayTick(now = Date.now()): Promise<number> {
  let taken = 0;
  let tried = 0;
  for (const mapId of [...dirty]) {
    if (tried >= PER_TICK) break;
    if (now - (lastTaken.get(mapId) ?? 0) < MIN_GAP_MS) continue;
    dirty.delete(mapId);
    lastTaken.set(mapId, now);
    tried++;
    try {
      if (await takeReplayFrame(mapId)) taken++;
    } catch (err) {
      log.warn(`frame for ${mapId} failed:`, err);
    }
  }
  // Forget maps quiet for a day, so these don't grow with every map ever touched.
  if (lastTaken.size > 5_000) {
    for (const [id, at] of lastTaken) if (now - at > 86_400_000) { lastTaken.delete(id); lastHash.delete(id); }
  }
  return taken;
}

/**
 * Drop frames past the window, keeping each map's last one before it as the
 * replay's start; and past a day old, keep only the last frame of each
 * quarter hour (a day in detail, the month in outline).
 */
export async function pruneReplay(): Promise<number> {
  const { rowCount: thinned } = await db.query(
    `DELETE FROM map_replay r
      WHERE r.taken_at < NOW() - ($1 || ' hours')::interval
        AND EXISTS (SELECT 1 FROM map_replay n
                     WHERE n.map_id = r.map_id AND n.taken_at > r.taken_at
                       AND n.taken_at < NOW() - ($1 || ' hours')::interval
                       AND floor(extract(epoch FROM n.taken_at) / ($2 * 60)) = floor(extract(epoch FROM r.taken_at) / ($2 * 60)))`,
    [String(THIN_AFTER_HOURS), THIN_TO_MINUTES]);
  const { rowCount } = await db.query(
    `DELETE FROM map_replay r
      WHERE r.taken_at < NOW() - ($1 || ' days')::interval
        AND EXISTS (SELECT 1 FROM map_replay n
                     WHERE n.map_id = r.map_id AND n.taken_at > r.taken_at
                       AND n.taken_at < NOW() - ($1 || ' days')::interval)`,
    [String(REPLAY_RETENTION_DAYS)]);
  return (thinned ?? 0) + (rowCount ?? 0);
}

export function startMapReplay(): void {
  setInterval(() => { replayTick().catch((err) => log.warn('tick failed:', err)); }, TICK_MS).unref();
  const prune = () => {
    pruneReplay()
      .then((n) => { if (n > 0) log.info(`pruned ${n} replay frame${n === 1 ? '' : 's'}`); })
      .catch((err) => log.warn('prune failed:', err));
  };
  prune();
  setInterval(prune, 6 * 60 * 60 * 1000).unref();
}
