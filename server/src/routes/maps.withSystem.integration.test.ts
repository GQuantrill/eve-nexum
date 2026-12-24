import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { mapsRouter } from './maps.js';

const dbReady = await ensureIntegrationDb();

interface U { id: number; characterId: number; ownerId: number }

function makeApp(u: U) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { session: Record<string, unknown> }).session = {
      userId: u.id, characterId: u.characterId, role: 'full',
      userCorpId: null, userAllianceId: null, ownerId: u.ownerId,
    };
    next();
  });
  app.use('/api/maps', mapsRouter);
  return app;
}

async function newUser(characterId: number): Promise<U> {
  const { rows } = await db.query<{ id: number }>(`INSERT INTO owners DEFAULT VALUES RETURNING id`);
  const ownerId = rows[0].id;
  const id = await seedUser({ characterId, role: 'full' });
  await db.query(`UPDATE users SET owner_id = $1 WHERE id = $2`, [ownerId, id]);
  return { id, characterId, ownerId };
}
async function map(u: U, name: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO maps (user_id, name, owner_id) VALUES ($1, $2, $3) RETURNING id`,
    [u.id, name, u.ownerId],
  );
  return rows[0].id;
}
async function addSystem(mapId: string, eveSystemId: number, name: string): Promise<void> {
  await db.query(
    `INSERT INTO map_systems (id, map_id, eve_system_id, name, system_class) VALUES ($1, $2, $3, $4, 'NS')`,
    [randomUUID(), mapId, eveSystemId, name],
  );
}

// The "isn't on this map" notice offers a switch to another map that has the
// system. It must only ever name maps the caller can already see.
describe.skipIf(!dbReady)('GET /api/maps/with-system/:eveSystemId', () => {
  const CFLF = 30001234;
  let me: U, other: U, chain: string, home: string, theirs: string;

  beforeEach(async () => {
    await truncateAll();
    me = await newUser(90000001);
    other = await newUser(90000002);
    chain = await map(me, 'Chain');
    home = await map(me, 'Home');
    theirs = await map(other, 'Secret');
    await addSystem(home, CFLF, 'CFLF-P');
    await addSystem(theirs, CFLF, 'CFLF-P');
  });

  it('lists only the caller\'s own maps that have the system', async () => {
    const res = await request(makeApp(me)).get(`/api/maps/with-system/${CFLF}`);
    expect(res.status).toBe(200);
    expect(res.body.maps).toEqual([{ id: home, name: 'Home' }]);
    expect(res.body.maps.map((m: { id: string }) => m.id)).not.toContain(theirs);
    expect(res.body.maps.map((m: { id: string }) => m.id)).not.toContain(chain);
  });

  it('is empty when no visible map has it', async () => {
    const res = await request(makeApp(me)).get('/api/maps/with-system/30009999');
    expect(res.status).toBe(200);
    expect(res.body.maps).toEqual([]);
  });

  it('refuses a bad id', async () => {
    const res = await request(makeApp(me)).get('/api/maps/with-system/abc');
    expect(res.status).toBe(400);
  });
});
