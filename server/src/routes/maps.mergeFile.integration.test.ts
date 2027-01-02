import { describe, it, expect, beforeEach, beforeAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import crypto from 'node:crypto';

import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { mapsRouter } from './maps.js';

const dbReady = await ensureIntegrationDb();

// Same bare app as the merge tests: the real router behind a fake session.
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

const A = 31100001, B = 31100002;

async function seedMap(userId: number, name: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO maps (user_id, name) VALUES ($1, $2) RETURNING id`, [userId, name]);
  return rows[0].id;
}
async function seedSystem(mapId: string, eveId: number, name: string, x = 0, y = 0): Promise<string> {
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO map_systems (id, map_id, eve_system_id, name, system_class, position_x, position_y)
     VALUES ($1, $2, $3, $4, 'C3', $5, $6)`, [id, mapId, eveId, name, x, y]);
  return id;
}
const mapCount = async (userId: number) =>
  (await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM maps WHERE user_id = $1`, [userId])).rows[0].n;

describe.skipIf(!dbReady)('merge a file into a map (integration)', () => {
  let ownerId: number;
  let app: express.Express;

  beforeAll(async () => {
    // The file importers look links up against the in-game gates (an SDE table).
    await db.query(`
      CREATE TABLE IF NOT EXISTS map_stargates (
        id INTEGER PRIMARY KEY, system_id INTEGER NOT NULL,
        destination_gate_id INTEGER NOT NULL, destination_system_id INTEGER NOT NULL)`);
  });

  beforeEach(async () => {
    await truncateAll();
    await db.query(`INSERT INTO solar_systems (id, name, class) VALUES ($1, 'J100001', 'C3'), ($2, 'J100002', 'C3')`, [A, B]);
    ownerId = await seedUser({ characterId: 900, role: 'full' });
    app = makeApp(ownerId);
  });

  it('merges a nexum backup: adds what is missing, keeps the link life, leaves no map behind', async () => {
    // A backup of a map with A -> B (a link with a clock) and a sig in A.
    const srcMap = await seedMap(ownerId, 'Exported');
    const srcA = await seedSystem(srcMap, A, 'J100001');
    const srcB = await seedSystem(srcMap, B, 'J100002', 300, 0);
    const expires = new Date(Date.now() + 10 * 3_600_000);
    await db.query(
      `INSERT INTO map_connections (id, map_id, source_id, target_id, connection_type, lifetime_expires_at)
       VALUES ($1, $2, $3, $4, 'standard', $5)`, [crypto.randomUUID(), srcMap, srcA, srcB, expires]);
    await db.query(`INSERT INTO map_signatures (system_id, sig_id, sig_type) VALUES ($1, 'ABC-123', 'relic')`, [srcA]);
    const backup = (await request(app).get(`/api/maps/${srcMap}/export`)).body;
    await db.query(`DELETE FROM maps WHERE id = $1`, [srcMap]);

    // The open map already has A.
    const destMap = await seedMap(ownerId, 'Mine');
    const destA = await seedSystem(destMap, A, 'J100001');

    const res = await request(app).post(`/api/maps/${destMap}/merge-file`).send({ format: 'nexum', file: backup });
    expect(res.status).toBe(200);
    expect(res.body.added).toEqual({ systems: 1, connections: 1, gates: 0, signatures: 1, structures: 0, drawings: 0 });

    const sys = await db.query<{ eve: number }>(
      `SELECT eve_system_id AS eve FROM map_systems WHERE map_id = $1 ORDER BY eve_system_id`, [destMap]);
    expect(sys.rows.map((r) => r.eve)).toEqual([A, B]);
    const link = await db.query<{ exp: Date }>(
      `SELECT lifetime_expires_at AS exp FROM map_connections WHERE map_id = $1`, [destMap]);
    expect(Math.abs(link.rows[0].exp.getTime() - expires.getTime())).toBeLessThan(1000);
    const sig = await db.query(`SELECT 1 FROM map_signatures WHERE system_id = $1 AND sig_id = 'ABC-123'`, [destA]);
    expect(sig.rows).toHaveLength(1);

    // The map the file was read into is gone.
    expect(await mapCount(ownerId)).toBe(1);
  });

  it('merges a Wanderer export', async () => {
    const destMap = await seedMap(ownerId, 'Mine');
    await seedSystem(destMap, A, 'J100001');
    const file = {
      version: 1, name: 'From Wanderer',
      systems: [{ solar_system_id: A, position: { x: 0, y: 0 } }, { solar_system_id: B, position: { x: 400, y: 0 } }],
      connections: [{ source: A, target: B, type: 0, mass_status: 0, ship_size_type: 2 }],
    };
    const res = await request(app).post(`/api/maps/${destMap}/merge-file`).send({ format: 'wanderer', file });
    expect(res.status).toBe(200);
    expect(res.body.added).toMatchObject({ systems: 1, connections: 1 });
    expect(await mapCount(ownerId)).toBe(1);
  });

  it("works at the map cap: the file's map never counts", async () => {
    const destMap = await seedMap(ownerId, 'Mine');
    for (let i = 0; i < 30; i++) await seedMap(ownerId, `filler ${i}`);
    const file = { systems: [{ id: B, position: { x: 0, y: 0 } }] };
    const res = await request(app).post(`/api/maps/${destMap}/merge-file`).send({ format: 'wanderer', file });
    expect(res.status).toBe(200);
    expect(res.body.added.systems).toBe(1);
  });

  it('turns away a bad file or format without touching the map', async () => {
    const destMap = await seedMap(ownerId, 'Mine');
    const bad = await request(app).post(`/api/maps/${destMap}/merge-file`).send({ format: 'wanderer', file: { systems: 'nope' } });
    expect(bad.status).toBe(400);
    const fmt = await request(app).post(`/api/maps/${destMap}/merge-file`).send({ format: 'toString', file: {} });
    expect(fmt.status).toBe(400);
    // A file read as the wrong format comes out empty: an error, not "+0".
    const wrong = await request(app).post(`/api/maps/${destMap}/merge-file`)
      .send({ format: 'nexum', file: { systems: [{ name: 'J124744', solar_system_id: A }], connections: [] } });
    expect(wrong.status).toBe(400);
    expect(await mapCount(ownerId)).toBe(1);
  });

  // The importers were split up for merge-file; importing still makes a map.
  it('still imports Wanderer, Pathfinder and Tripwire files as new maps', async () => {
    const wanderer = await request(app).post('/api/maps/import/wanderer').send({
      name: 'W', systems: [{ id: A, position: { x: 0, y: 0 } }, { id: B, position: { x: 400, y: 0 } }],
      connections: [{ source: A, target: B }],
    });
    expect(wanderer.status).toBe(201);
    expect(wanderer.body.imported).toMatchObject({ systems: 2, connections: 1 });

    const pathfinder = await request(app).post('/api/maps/import/pathfinder').send({
      config: { name: 'P' },
      data: { systems: [{ id: 1, systemId: A, position: { x: 0, y: 0 } }, { id: 2, systemId: B, position: { x: 400, y: 0 } }],
              connections: [{ source: 1, target: 2, scope: 'wh', type: ['wh_eol'] }] },
    });
    expect(pathfinder.status).toBe(201);
    expect(pathfinder.body.imported).toMatchObject({ systems: 2, connections: 1 });

    const tripwire = await request(app).post('/api/maps/import/tripwire').send({
      name: 'T',
      signatures: { 1: { id: 1, signatureID: 'ABC-123', systemID: A, type: 'wormhole' }, 2: { id: 2, signatureID: '???', systemID: B, type: 'wormhole' } },
      wormholes: { 9: { initialID: 1, secondaryID: 2, type: 'K162', life: 'stable', mass: 'stable' } },
    });
    expect(tripwire.status).toBe(201);
    expect(tripwire.body.imported).toMatchObject({ systems: 2, connections: 1, signatures: 2 });

    const names = await db.query<{ name: string }>(`SELECT name FROM maps WHERE user_id = $1 ORDER BY name`, [ownerId]);
    expect(names.rows.map((r) => r.name)).toEqual(['P', 'T', 'W']);
  });

  it("won't merge into a map the caller can't edit (404)", async () => {
    const other = await seedUser({ characterId: 901 });
    const theirs = await seedMap(other, 'Not yours');
    const res = await request(app).post(`/api/maps/${theirs}/merge-file`)
      .send({ format: 'wanderer', file: { systems: [{ id: B, position: { x: 0, y: 0 } }] } });
    expect(res.status).toBe(404);
    const n = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM map_systems WHERE map_id = $1`, [theirs]);
    expect(n.rows[0].n).toBe(0);
  });
});
