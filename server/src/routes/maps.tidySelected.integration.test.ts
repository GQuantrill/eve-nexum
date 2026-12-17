import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { mapsRouter } from './maps.js';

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

// Four K-space systems in one region, in a row west to east on the star map.
const STARS = [30900001, 30900002, 30900003, 30900004];

describe.skipIf(!dbReady)('tidy layout for selected systems (integration)', () => {
  let me: number, mapId: string;
  const ids: string[] = [];

  beforeEach(async () => {
    await truncateAll();
    for (const [k, id] of STARS.entries()) {
      await db.query(
        `INSERT INTO solar_systems (id, name, class, region_id, pos2d_x, pos2d_y) VALUES ($1, $2, 'HS', 10009999, $3, 0)
         ON CONFLICT (id) DO UPDATE SET pos2d_x = EXCLUDED.pos2d_x, pos2d_y = 0, region_id = 10009999, class = 'HS'`,
        [id, `T${k}`, k * 100]);
    }
    me = await seedUser({ characterId: 900, role: 'full' });
    mapId = (await db.query<{ id: string }>(`INSERT INTO maps (user_id, name) VALUES ($1, 'M') RETURNING id`, [me])).rows[0].id;
    ids.length = 0;
    // Scrambled: east-most first, all far down the map.
    const at = [[5000, 5000], [5000, 5600], [5000, 6200], [5000, 6800]];
    for (const [k, id] of [...STARS].reverse().entries()) {
      ids.push((await db.query<{ id: string }>(
        `INSERT INTO map_systems (id, map_id, eve_system_id, name, system_class, position_x, position_y)
         VALUES (gen_random_uuid(), $1, $2, $3, 'HS', $4, $5) RETURNING id`,
        [mapId, id, `T${STARS.indexOf(id)}`, at[k][0], at[k][1]])).rows[0].id);
    }
  });

  it('moves only the selection, into its real shape, where it was', async () => {
    const pick = ids.slice(0, 3); // T3, T2, T1; T0 stays
    const res = await request(makeApp(me)).post(`/api/maps/${mapId}/geographic-layout`).send({ systemIds: pick });
    expect(res.status).toBe(200);
    expect(res.body.repositioned).toBe(3);
    const pos = new Map((await db.query<{ id: string; name: string; x: number; y: number }>(
      `SELECT id, name, position_x AS x, position_y AS y FROM map_systems WHERE map_id = $1`, [mapId])).rows.map((r) => [r.name, r]));
    // Untouched.
    expect([pos.get('T0')!.x, pos.get('T0')!.y]).toEqual([5000, 6800]);
    // West to east, as on the star map.
    expect(pos.get('T1')!.x).toBeLessThan(pos.get('T2')!.x);
    expect(pos.get('T2')!.x).toBeLessThan(pos.get('T3')!.x);
    // Still where the selection was, not the map's top left.
    for (const n of ['T1', 'T2', 'T3']) expect(pos.get(n)!.y).toBeGreaterThan(4000);
  });

  it('keeps a wormhole-only group where it was, wherever that is', async () => {
    // Three linked wormhole systems (no star-map position, nothing linked
    // outside them), tidied at two different places on the map.
    const tidyAt = async (ox: number, oy: number) => {
      const wh: string[] = [];
      for (const [k, [x, y]] of [[0, 0], [700, 300], [200, 900]].entries()) {
        wh.push((await db.query<{ id: string }>(
          `INSERT INTO map_systems (id, map_id, name, system_class, position_x, position_y)
           VALUES (gen_random_uuid(), $1, $2, 'C3', $3, $4) RETURNING id`,
          [mapId, `J${ox}-${k}`, ox + x, oy + y])).rows[0].id);
      }
      for (const [a, b] of [[0, 1], [1, 2]]) {
        await db.query(`INSERT INTO map_connections (id, map_id, source_id, target_id) VALUES (gen_random_uuid(), $1, $2, $3)`,
          [mapId, wh[a], wh[b]]);
      }
      expect((await request(makeApp(me)).post(`/api/maps/${mapId}/geographic-layout`).send({ systemIds: wh })).status).toBe(200);
      const { rows } = await db.query<{ x: number; y: number }>(
        `SELECT position_x AS x, position_y AS y FROM map_systems WHERE id = ANY($1::uuid[]) ORDER BY name`, [wh]);
      return rows.map((r) => [r.x - ox, r.y - oy]);
    };
    const near = await tidyAt(20000, 20000);
    const far = await tidyAt(60000, 40000);
    // Same layout, each in its own place: not dropped at the map's top left.
    expect(far).toEqual(near);
    for (const [x, y] of near) { expect(Math.abs(x)).toBeLessThan(3000); expect(Math.abs(y)).toBeLessThan(3000); }
  });

  it('wants two or more systems', async () => {
    expect((await request(makeApp(me)).post(`/api/maps/${mapId}/geographic-layout`).send({ systemIds: [ids[0]] })).status).toBe(400);
  });
});
