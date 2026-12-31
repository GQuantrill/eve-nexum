import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { mapsRouter } from './maps.js';
import { takeReplayFrame, pruneReplay, markReplay, replayTick } from '../services/mapReplay.js';

const dbReady = await ensureIntegrationDb();

function makeApp(userId: number, apiKey = false) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (apiKey) {
      (req as express.Request & { apiAuth: unknown }).apiAuth = { apiScope: 'read', userId, characterId: userId, characterName: `Pilot ${userId}`, role: 'full' };
    }
    (req as express.Request & { session: Record<string, unknown> }).session =
      { userId, characterId: userId, characterName: `Pilot ${userId}`, role: 'full', userCorpId: null, userAllianceId: null };
    next();
  });
  app.use('/api/maps', mapsRouter);
  return app;
}

describe.skipIf(!dbReady)('history replay (integration)', () => {
  let me: number, other: number, mapId: string;
  const addSystem = (name: string, x: number) => db.query<{ id: string }>(
    `INSERT INTO map_systems (id, map_id, name, system_class, position_x, position_y)
     VALUES (gen_random_uuid(), $1, $2, 'c3', $3, 0) RETURNING id`, [mapId, name, x]);

  beforeEach(async () => {
    await truncateAll();
    me = await seedUser({ characterId: 910, role: 'full' });
    other = await seedUser({ characterId: 911, role: 'full' });
    const { rows } = await db.query<{ id: string }>(`INSERT INTO maps (user_id, name) VALUES ($1, 'R') RETURNING id`, [me]);
    mapId = rows[0].id;
  });

  it('saves a frame only when the chain differs, and serves it back', async () => {
    const { rows: [a] } = await addSystem('J100001', 0);
    expect(await takeReplayFrame(mapId)).toBe(true);
    expect(await takeReplayFrame(mapId)).toBe(false);          // unchanged
    await db.query(`UPDATE map_systems SET position_x = 3 WHERE id = $1`, [a.id]);
    expect(await takeReplayFrame(mapId)).toBe(false);          // a nudge inside the grid
    const { rows: [b] } = await addSystem('J100002', 300);
    await db.query(
      `INSERT INTO map_connections (id, map_id, source_id, target_id, connection_type) VALUES (gen_random_uuid(), $1, $2, $3, 'wormhole')`,
      [mapId, a.id, b.id]);
    expect(await takeReplayFrame(mapId)).toBe(true);

    const app = makeApp(me);
    const list = await request(app).get(`/api/maps/${mapId}/replay`);
    expect(list.status).toBe(200);
    expect(list.body.frames.map((f: { systems: number }) => f.systems)).toEqual([1, 2]);
    const ids = list.body.frames.map((f: { id: string }) => f.id);
    const got = await request(app).get(`/api/maps/${mapId}/replay/${ids.join(',')}`);
    const last = got.body.frames[ids[1]];
    expect(last.s.map((s: unknown[]) => s[2]).sort()).toEqual(['J100001', 'J100002']);
    expect(last.c).toHaveLength(1);
    expect(Object.keys(got.body.frames)).toHaveLength(2);
    expect((await request(app).get(`/api/maps/${mapId}/replay/${Array(21).fill(ids[0]).join(',')}`)).status).toBe(400);
  });

  it('marks from events and takes one frame a minute at most', async () => {
    await addSystem('J100001', 0);
    markReplay(mapId, 'sig.changed');                          // doesn't count
    expect(await replayTick(1e15)).toBe(0);
    markReplay(mapId, 'system.add');
    expect(await replayTick(2e15)).toBe(1);
    await addSystem('J100002', 300);
    markReplay(mapId, 'system.add');
    expect(await replayTick(2e15 + 1000)).toBe(0);             // too soon: stays marked
    expect(await replayTick(2e15 + 61_000)).toBe(1);
  });

  it('starts one on first look, and only for people who can open the map', async () => {
    await addSystem('J100001', 0);
    expect((await request(makeApp(me)).get(`/api/maps/${mapId}/replay`)).body.frames).toHaveLength(1);
    expect((await request(makeApp(other)).get(`/api/maps/${mapId}/replay`)).status).toBe(404);
    const { rows: [f] } = await db.query<{ id: string }>(`SELECT id::text FROM map_replay WHERE map_id = $1`, [mapId]);
    expect((await request(makeApp(other)).get(`/api/maps/${mapId}/replay/${f.id}`)).status).toBe(404);
    // Another map's frame id isn't served from this one.
    const { rows: [m2] } = await db.query<{ id: string }>(`INSERT INTO maps (user_id, name) VALUES ($1, 'R2') RETURNING id`, [me]);
    expect((await request(makeApp(me)).get(`/api/maps/${m2.id}/replay/${f.id}`)).body.frames).toEqual({});
    expect((await request(makeApp(me, true)).get(`/api/maps/${mapId}/replay`)).status).toBe(404);
  });

  it('thins frames past a day to one a quarter hour', async () => {
    // Three in one quarter hour two days ago, one in the next: the last of each stays.
    const base = `date_trunc('hour', NOW() - interval '2 days')`;
    for (const [m, h] of [[1, 'a'], [5, 'b'], [9, 'c'], [20, 'd']] as const) {
      await db.query(
        `INSERT INTO map_replay (map_id, taken_at, hash, systems, connections, data)
         VALUES ($1, ${base} + ($2 || ' minutes')::interval, $3, 0, 0, '\\x00')`, [mapId, String(m), h]);
    }
    await pruneReplay();
    const { rows } = await db.query<{ hash: string }>(`SELECT hash FROM map_replay WHERE map_id = $1 ORDER BY taken_at`, [mapId]);
    expect(rows.map((r) => r.hash)).toEqual(['c', 'd']);
  });

  it('prunes past 30 days but keeps the last frame before as the start', async () => {
    for (const days of [40, 35, 31, 2]) {
      await db.query(
        `INSERT INTO map_replay (map_id, taken_at, hash, systems, connections, data)
         VALUES ($1, NOW() - ($2 || ' days')::interval, $2, 0, 0, '\\x00')`, [mapId, String(days)]);
    }
    expect(await pruneReplay()).toBe(2);
    const { rows } = await db.query<{ hash: string }>(`SELECT hash FROM map_replay WHERE map_id = $1 ORDER BY taken_at`, [mapId]);
    expect(rows.map((r) => r.hash)).toEqual(['31', '2']);
  });
});
