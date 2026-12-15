import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { mapsRouter } from '../routes/maps.js';
import { sweepGateExpiry } from './gateExpiry.js';

const dbReady = await ensureIntegrationDb();

function makeApp(userId: number, role: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { session: Record<string, unknown> }).session =
      { userId, characterId: userId, role, userCorpId: null, userAllianceId: null };
    next();
  });
  app.use('/api/maps', mapsRouter);
  return app;
}

describe.skipIf(!dbReady)('gate links far from home expire (integration)', () => {
  let me: number, mapId: string;
  const ids: Record<string, string> = {};

  beforeEach(async () => {
    await truncateAll();
    me = await seedUser({ characterId: 900, role: 'full' });
    mapId = (await db.query<{ id: string }>(`INSERT INTO maps (user_id, name) VALUES ($1, 'M') RETURNING id`, [me])).rows[0].id;
    // home -wh- a -gate- b -gate- c
    for (const [k, cls, home] of [['home', 'C3', true], ['a', 'HS', false], ['b', 'HS', false], ['c', 'LS', false]] as const) {
      ids[k] = (await db.query<{ id: string }>(
        `INSERT INTO map_systems (id, map_id, name, system_class, is_home) VALUES (gen_random_uuid(), $1, $2, $3, $4) RETURNING id`,
        [mapId, k, cls, home])).rows[0].id;
    }
    for (const [a, b, type] of [['home', 'a', 'standard'], ['a', 'b', 'gate'], ['b', 'c', 'gate']]) {
      await db.query(
        `INSERT INTO map_connections (id, map_id, source_id, target_id, connection_type, created_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, NOW() - interval '10 hours')`, [mapId, ids[a], ids[b], type]);
    }
  });

  it('is off until set, then takes the far gate links and the systems they leave alone', async () => {
    const app = makeApp(me, 'full');
    await sweepGateExpiry();
    expect((await db.query(`SELECT 1 FROM map_connections WHERE map_id = $1`, [mapId])).rowCount).toBe(3);

    expect((await request(app).patch(`/api/maps/${mapId}`).send({ gateExpiry: { jumps: 2, hours: 4 } })).status).toBe(200);
    expect((await request(app).get(`/api/maps/${mapId}`)).body.gateExpiry).toEqual({ jumps: 2, hours: 4 });

    await sweepGateExpiry();
    const left = await db.query<{ name: string }>(`SELECT name FROM map_systems WHERE map_id = $1 ORDER BY name`, [mapId]);
    expect(left.rows.map((r) => r.name)).toEqual(['a', 'b', 'home']);
    expect((await db.query(`SELECT 1 FROM map_connections WHERE map_id = $1`, [mapId])).rowCount).toBe(2);

    expect((await request(app).patch(`/api/maps/${mapId}`).send({ gateExpiry: null })).status).toBe(200);
    expect((await request(app).get(`/api/maps/${mapId}`)).body.gateExpiry).toBeNull();
  });

  it('refuses nonsense', async () => {
    const app = makeApp(me, 'full');
    for (const gateExpiry of [{ jumps: 0, hours: 4 }, { jumps: 2.5, hours: 4 }, { jumps: 2, hours: 0 }, { jumps: 2, hours: 1000 }, 'x']) {
      expect((await request(app).patch(`/api/maps/${mapId}`).send({ gateExpiry })).status).toBe(400);
    }
  });
});
