import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { mapsRouter } from './maps.js';
import { shareRouter } from './share.js';

const dbReady = await ensureIntegrationDb();

// The shared roll plan rides on the connection: saved through the ordinary
// connection PATCH, cleaned on the way in, and read back with the map.
describe.skipIf(!dbReady)('roll plan on a connection', () => {
  let app: express.Express;
  let mapId: string;
  let connId: string;

  beforeEach(async () => {
    await truncateAll();
    const me = await seedUser({ characterId: 9_300_001, role: 'full' });
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as express.Request & { session: Record<string, unknown> }).session = {
        userId: me, characterId: 9_300_001, role: 'full', userCorpId: null, userAllianceId: null, ownerId: null,
      };
      next();
    });
    app.use('/api/maps', mapsRouter);
    app.use('/api/share', shareRouter);
    mapId = (await db.query<{ id: string }>(`INSERT INTO maps (user_id, name) VALUES ($1, 'M') RETURNING id`, [me])).rows[0].id;
    const a = randomUUID(), b = randomUUID();
    for (const [id, n] of [[a, 1], [b, 2]] as const) {
      await db.query(`INSERT INTO map_systems (id, map_id, eve_system_id, name, system_class) VALUES ($1, $2, $3, $4, 'C3')`,
        [id, mapId, 31000000 + n, `J${n}`]);
    }
    connId = randomUUID();
    await db.query(`INSERT INTO map_connections (id, map_id, source_id, target_id, wh_type) VALUES ($1, $2, $3, $4, 'D845')`,
      [connId, mapId, a, b]);
  });

  const plan = {
    ships: [{ id: 'a', name: 'BS 1', coldKg: 100e6, hotKg: 200e6, sneaky: '<script>' }],
    passes: [{ id: 'p1', shipId: 'a', hot: false, out: true, kg: 100e6, at: '2026-12-27T10:00:00Z', usedAfter: 100e6 }],
    obs: [{ used: 100e6, state: 'fresh', at: '2026-12-27T10:00:01Z' }],
    rev: 1,
  };
  const patch = (body: unknown) => request(app).patch(`/api/maps/${mapId}/connections/${connId}`).send(body as object);

  it('saves a cleaned plan and reads it back with the map', async () => {
    await request(app).patch(`/api/maps/${mapId}/connections/${connId}`).send({ rollPlan: plan, massUsed: 100e6 }).expect(200);
    const { rows } = await db.query<{ roll_plan: { ships: Array<Record<string, unknown>> } }>(
      `SELECT roll_plan FROM map_connections WHERE id = $1`, [connId]);
    expect(rows[0].roll_plan.ships[0]).toEqual({ id: 'a', name: 'BS 1', coldKg: 100e6, hotKg: 200e6 });
    const res = await request(app).get(`/api/maps/${mapId}`).expect(200);
    const conn = (res.body.connections as Array<{ id: string; rollPlan: unknown }>).find((c) => c.id === connId);
    expect(conn?.rollPlan).toMatchObject({ passes: [{ id: 'p1' }], obs: [{ state: 'fresh' }] });
  });

  it('clears it', async () => {
    await request(app).patch(`/api/maps/${mapId}/connections/${connId}`).send({ rollPlan: plan }).expect(200);
    await request(app).patch(`/api/maps/${mapId}/connections/${connId}`).send({ rollPlan: null }).expect(200);
    const { rows } = await db.query(`SELECT roll_plan FROM map_connections WHERE id = $1`, [connId]);
    expect(rows[0].roll_plan).toBeNull();
  });

  it('refuses something that is not a plan, or a plan with no save count', async () => {
    await patch({ rollPlan: 'drop table' }).expect(400);
    await patch({ rollPlan: { ...plan, rev: 0 } }).expect(400);
  });

  it('keeps the plan out of a public share link', async () => {
    await patch({ rollPlan: plan, massUsed: 100e6 }).expect(200);
    const token = randomUUID();
    await db.query(`UPDATE maps SET share_token = $1, share_expires_at = NOW() + interval '1 hour' WHERE id = $2`, [token, mapId]);
    const res = await request(app).get(`/api/share/${token}`).expect(200);
    const conn = (res.body.connections as Array<Record<string, unknown>>).find((c) => c.id === connId);
    expect(conn).toBeDefined();
    expect(conn).not.toHaveProperty('rollPlan');
    expect(conn?.massUsed).toBe(100e6);
  });

  it('refuses a save made from an out-of-date plan, and changes nothing', async () => {
    await patch({ rollPlan: plan, massUsed: 100e6 }).expect(200);
    // A second roller, who had the plan at save 1, flies a pass.
    await patch({ rollPlan: { ...plan, passes: [], rev: 2 }, massUsed: 200e6 }).expect(200);
    // The first roller, still at save 1, saves too: refused, nothing written.
    const res = await patch({ rollPlan: { ...plan, obs: [], rev: 2 }, massUsed: 300e6 }).expect(409);
    expect(res.body.current).toMatchObject({ massUsed: 200e6, rollPlan: { rev: 2, passes: [] } });
    const { rows } = await db.query(`SELECT mass_used, roll_plan FROM map_connections WHERE id = $1`, [connId]);
    expect(Number(rows[0].mass_used)).toBe(200e6);
    expect(rows[0].roll_plan.rev).toBe(2);
    // Saved from the latest copy, it goes through.
    await patch({ rollPlan: { ...plan, rev: 3 } }).expect(200);
  });
});
