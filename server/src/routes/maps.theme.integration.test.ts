import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const state = vi.hoisted(() => ({ over: {} as Record<string, unknown> }));
vi.mock('../config.js', async (importActual) => {
  const base = (await importActual<typeof import('../config.js')>()).config as Record<string, unknown>;
  return { config: new Proxy({}, { get: (_t, k: string) => (k in state.over ? state.over[k] : base[k]) }) };
});

import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { mapsRouter } from './maps.js';

const dbReady = await ensureIntegrationDb();
const CORP = 98000001;
state.over = { corpMode: true, corpIds: [CORP], corpMapShared: true };
const SEEDS = { primary: '#a03030', highlight: '#F0C040', bg: '#0a0808', accent: '#e0e0e0' };

function makeApp(userId: number, role: string, corpId: number | null) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { session: Record<string, unknown> }).session =
      { userId, characterId: userId, role, userCorpId: corpId, userAllianceId: null };
    next();
  });
  app.use('/api/maps', mapsRouter);
  return app;
}

describe.skipIf(!dbReady)('map colour theme (integration)', () => {
  let me: number, mapId: string;

  beforeEach(async () => {
    await truncateAll();
    me = await seedUser({ characterId: 900, role: 'full' });
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO maps (user_id, name) VALUES ($1, 'M') RETURNING id`, [me]);
    mapId = rows[0].id;
  });

  it('sets, reads back and clears a map theme', async () => {
    const app = makeApp(me, 'full', null);
    const put = await request(app).patch(`/api/maps/${mapId}`).send({ theme: { name: ' Red ', seeds: SEEDS, x: 1 } });
    expect(put.status).toBe(200);
    const got = await request(app).get(`/api/maps/${mapId}`);
    expect(got.body.theme).toEqual({ name: 'Red', seeds: { ...SEEDS, highlight: '#f0c040' } });
    const list = await request(app).get('/api/maps');
    expect(list.body.maps.find((m: { id: string }) => m.id === mapId).theme.name).toBe('Red');

    expect((await request(app).patch(`/api/maps/${mapId}`).send({ theme: null })).status).toBe(200);
    expect((await request(app).get(`/api/maps/${mapId}`)).body.theme).toBeNull();
  });

  it('refuses a theme that is not four #rrggbb colours', async () => {
    const app = makeApp(me, 'full', null);
    for (const theme of [{ seeds: { ...SEEDS, bg: 'red' } }, { seeds: { ...SEEDS, bg: '#000;x:url(y)' } }, 'red', 5]) {
      expect((await request(app).patch(`/api/maps/${mapId}`).send({ theme })).status).toBe(400);
    }
    const { rows } = await db.query(`SELECT theme FROM maps WHERE id = $1`, [mapId]);
    expect(rows[0].theme).toBeNull();
  });

  it('on a corp map, only full or admin may set it', async () => {
    const owner = await seedUser({ characterId: 901, corpId: CORP, role: 'admin' });
    const member = await seedUser({ characterId: 902, corpId: CORP, role: 'edit' });
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO maps (user_id, name, corp_id) VALUES ($1, 'Corp', $2) RETURNING id`, [owner, CORP]);
    const corpMap = rows[0].id;
    const res = await request(makeApp(member, 'edit', CORP)).patch(`/api/maps/${corpMap}`).send({ theme: { seeds: SEEDS } });
    expect(res.status).toBe(403);
    expect((await request(makeApp(owner, 'admin', CORP)).patch(`/api/maps/${corpMap}`).send({ theme: { seeds: SEEDS } })).status).toBe(200);
  });
});
