import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { mapsRouter } from './maps.js';

const dbReady = await ensureIntegrationDb();

// Many systems moved in one request (a redraw, a dragged selection).
describe.skipIf(!dbReady)('POST /:mapId/positions', () => {
  let app: express.Express;
  let mapId: string, otherMap: string;
  const a = randomUUID(), b = randomUUID(), foreign = randomUUID();

  beforeEach(async () => {
    await truncateAll();
    const me = await seedUser({ characterId: 9_400_001, role: 'full' });
    const them = await seedUser({ characterId: 9_400_002, role: 'full' });
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as express.Request & { session: Record<string, unknown> }).session = {
        userId: me, characterId: 9_400_001, role: 'full', userCorpId: null, userAllianceId: null, ownerId: null,
      };
      next();
    });
    app.use('/api/maps', mapsRouter);
    mapId = (await db.query<{ id: string }>(`INSERT INTO maps (user_id, name) VALUES ($1, 'M') RETURNING id`, [me])).rows[0].id;
    otherMap = (await db.query<{ id: string }>(`INSERT INTO maps (user_id, name) VALUES ($1, 'N') RETURNING id`, [them])).rows[0].id;
    const sys = (id: string, map: string, n: number) => db.query(
      `INSERT INTO map_systems (id, map_id, eve_system_id, name, system_class) VALUES ($1, $2, $3, $4, 'C3')`,
      [id, map, 31000000 + n, `J${n}`]);
    await sys(a, mapId, 1); await sys(b, mapId, 2); await sys(foreign, otherMap, 3);
  });

  const pos = async (id: string) =>
    (await db.query<{ x: number; y: number }>(`SELECT position_x AS x, position_y AS y FROM map_systems WHERE id = $1`, [id])).rows[0];

  it('moves every listed system of the map in one go', async () => {
    const res = await request(app).post(`/api/maps/${mapId}/positions`)
      .send({ positions: [{ id: a, x: 100, y: 200 }, { id: b, x: -50, y: 75.5 }] }).expect(200);
    expect(res.body.moved).toBe(2);
    expect(await pos(a)).toEqual({ x: 100, y: 200 });
    expect(await pos(b)).toEqual({ x: -50, y: 75.5 });
  });

  it('leaves systems of other maps alone', async () => {
    const res = await request(app).post(`/api/maps/${mapId}/positions`)
      .send({ positions: [{ id: foreign, x: 999, y: 999 }] }).expect(200);
    expect(res.body.moved).toBe(0);
    expect(await pos(foreign)).toEqual({ x: 0, y: 0 });
    // And a map you can't see at all is refused.
    await request(app).post(`/api/maps/${otherMap}/positions`)
      .send({ positions: [{ id: foreign, x: 1, y: 1 }] }).expect(404);
  });

  it('refuses bad input', async () => {
    await request(app).post(`/api/maps/${mapId}/positions`).send({ positions: [] }).expect(400);
    await request(app).post(`/api/maps/${mapId}/positions`).send({ positions: [{ id: a, x: 'x', y: 1 }] }).expect(400);
    await request(app).post(`/api/maps/${mapId}/positions`).send({ positions: [{ id: a, x: 1e9, y: 1 }] }).expect(400);
    await request(app).post(`/api/maps/${mapId}/positions`).send({ positions: [{ id: 'nope', x: 1, y: 1 }] }).expect(400);
  });
});
