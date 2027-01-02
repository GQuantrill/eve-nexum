import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import crypto from 'node:crypto';

import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { mapsRouter } from './maps.js';

const dbReady = await ensureIntegrationDb();

function makeApp(userId: number) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { session: Record<string, unknown> }).session =
      { userId, characterId: 900, role: 'full', userCorpId: null, userAllianceId: null };
    next();
  });
  app.use('/api/maps', mapsRouter);
  return app;
}

describe.skipIf(!dbReady)('connection jump log (integration)', () => {
  let app: express.Express;
  let mapId: string;
  let connId: string;

  beforeEach(async () => {
    await truncateAll();
    const ownerId = await seedUser({ characterId: 900, role: 'full' });
    app = makeApp(ownerId);
    mapId = (await db.query<{ id: string }>(
      `INSERT INTO maps (user_id, name) VALUES ($1, 'Jumps') RETURNING id`, [ownerId])).rows[0].id;
    const sys = async (eve: number) => {
      const id = crypto.randomUUID();
      await db.query(`INSERT INTO map_systems (id, map_id, eve_system_id, name, system_class)
                      VALUES ($1, $2, $3, $4, 'C4')`, [id, mapId, eve, `J${eve}`]);
      return id;
    };
    const a = await sys(31000001), b = await sys(31000002);
    connId = crypto.randomUUID();
    await db.query(`INSERT INTO map_connections (id, map_id, source_id, target_id) VALUES ($1, $2, $3, $4)`,
      [connId, mapId, a, b]);
  });

  const post = (body: object) =>
    request(app).post(`/api/maps/${mapId}/connections/${connId}/jumps`).send(body);
  const count = async () =>
    Number((await db.query(`SELECT COUNT(*) FROM map_connection_jumps WHERE connection_id = $1`, [connId])).rows[0].count);

  it('logs one crossing once when it is reported twice, but the jump back and a later one count', async () => {
    expect((await post({ shipTypeId: 587, direction: 'forward' })).status).toBe(201);
    // A second tab (or the alt poll) reporting the same crossing.
    expect((await post({ shipTypeId: 587, direction: 'forward' })).status).toBe(204);
    expect(await count()).toBe(1);
    // The jump back is a new crossing, and so is going through again after it.
    expect((await post({ shipTypeId: 587, direction: 'reverse' })).status).toBe(201);
    expect((await post({ shipTypeId: 587, direction: 'forward' })).status).toBe(201);
    expect(await count()).toBe(3);
  });

  it('a report asking the server for the ship logs nothing when none can be read', async () => {
    // The seeded pilot has no token, so ESI can't be asked.
    expect((await post({ direction: 'forward', shipFromEsi: true })).status).toBe(204);
    expect(await count()).toBe(0);
  });
});
