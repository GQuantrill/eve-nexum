import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { mapsRouter } from '../routes/maps.js';
import { sweepSigAge } from './sigAgeSweep.js';

const dbReady = await ensureIntegrationDb();

function makeApp(userId: number) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { session: Record<string, unknown> }).session =
      { userId, characterId: userId, role: 'full', userCorpId: null, userAllianceId: null };
    next();
  });
  app.use('/api/maps', mapsRouter);
  return app;
}

describe.skipIf(!dbReady)('removing signatures nobody has seen for N days (integration)', () => {
  let me: number, mapId: string, sysA: string, sysB: string;

  const sig = async (sigId: string, sigType: string, ageDays: number, on = sysA) =>
    (await db.query<{ id: string }>(
      `INSERT INTO map_signatures (system_id, sig_id, sig_type, created_at, updated_at)
       VALUES ($1, $2, $3, NOW() - make_interval(days => $4), NOW() - make_interval(days => $4)) RETURNING id`,
      [on, sigId, sigType, ageDays])).rows[0].id;
  const left = async () => (await db.query<{ sig_id: string }>(
    `SELECT sig_id FROM map_signatures ORDER BY sig_id`)).rows.map((r) => r.sig_id);

  beforeEach(async () => {
    await truncateAll();
    me = await seedUser({ characterId: 900, role: 'full' });
    mapId = (await db.query<{ id: string }>(`INSERT INTO maps (user_id, name) VALUES ($1, 'M') RETURNING id`, [me])).rows[0].id;
    [sysA, sysB] = await Promise.all(['A', 'B'].map(async (n) => (await db.query<{ id: string }>(
      `INSERT INTO map_systems (id, map_id, name, system_class) VALUES (gen_random_uuid(), $1, $2, 'C3') RETURNING id`,
      [mapId, n])).rows[0].id));
  });

  it('is off until set, then removes only what is older than the limit and not holding a connection up', async () => {
    const app = makeApp(me);
    await sig('OLD-001', 'combat', 40);
    await sig('NEW-001', 'relic', 2);
    const backing = await sig('WHC-001', 'wormhole', 40);
    await db.query(`INSERT INTO map_connections (id, map_id, source_id, target_id, source_signature_id)
                    VALUES (gen_random_uuid(), $1, $2, $3, $4)`, [mapId, sysA, sysB, backing]);

    await sweepSigAge();
    expect(await left()).toEqual(['NEW-001', 'OLD-001', 'WHC-001']);

    expect((await request(app).patch(`/api/maps/${mapId}`).send({ sigMaxAgeDays: 30 })).status).toBe(200);
    expect((await request(app).get(`/api/maps/${mapId}`)).body.sigMaxAgeDays).toBe(30);
    await sweepSigAge();
    expect(await left()).toEqual(['NEW-001', 'WHC-001']);
  });

  it('a paste that still lists a signature restarts its clock', async () => {
    const app = makeApp(me);
    await sig('KEP-001', 'combat', 10);
    await sig('GON-001', 'combat', 10);
    const seen = await request(app).post(`/api/maps/${mapId}/systems/${sysA}/signatures/seen`).send({ sigIds: ['kep-001'] });
    expect(seen.body).toEqual({ seen: 1 });
    await request(app).patch(`/api/maps/${mapId}`).send({ sigMaxAgeDays: 7 });
    await sweepSigAge();
    expect(await left()).toEqual(['KEP-001']);
  });

  it('refuses nonsense', async () => {
    const app = makeApp(me);
    for (const sigMaxAgeDays of [0, 61, 2.5, 'x']) {
      expect((await request(app).patch(`/api/maps/${mapId}`).send({ sigMaxAgeDays })).status).toBe(400);
    }
    expect((await request(app).patch(`/api/maps/${mapId}`).send({ sigMaxAgeDays: null })).status).toBe(200);
  });
});
