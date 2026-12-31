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
import { MAX_NOTES_PER_MAP } from '../services/mapNotes.js';

const dbReady = await ensureIntegrationDb();

function makeApp(userId: number, role: string, extra: Record<string, unknown> = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { session: Record<string, unknown> }).session =
      { userId, characterId: userId, characterName: `Pilot ${userId}`, role, userCorpId: null, userAllianceId: null, ...extra };
    next();
  });
  app.use('/api/maps', mapsRouter);
  return app;
}

describe.skipIf(!dbReady)('map notes (integration)', () => {
  let me: number, other: number, mapId: string;

  beforeEach(async () => {
    await truncateAll();
    me = await seedUser({ characterId: 900, role: 'full' });
    other = await seedUser({ characterId: 901, role: 'full' });
    const { rows } = await db.query<{ id: string }>(`INSERT INTO maps (user_id, name) VALUES ($1, 'M') RETURNING id`, [me]);
    mapId = rows[0].id;
  });

  it('adds, edits, lists and removes a note, with who did it and history', async () => {
    const app = makeApp(me, 'full');
    const add = await request(app).post(`/api/maps/${mapId}/notes`)
      .send({ kind: 'note', x: 10, y: 20, w: 200, h: 120, text: 'Bring a cloaky', color: 'blue' });
    expect(add.status).toBe(201);
    expect(add.body).toMatchObject({ kind: 'note', x: 10, text: 'Bring a cloaky', color: 'blue', createdBy: `Pilot ${me}` });

    const moved = await request(app).patch(`/api/maps/${mapId}/notes/${add.body.id}`).send({ x: 50, text: 'Bring two' });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ x: 50, y: 20, text: 'Bring two', updatedBy: `Pilot ${me}` });

    const list = await request(app).get(`/api/maps/${mapId}/notes`);
    expect(list.body).toHaveLength(1);

    expect((await request(app).delete(`/api/maps/${mapId}/notes/${add.body.id}`)).status).toBe(204);
    expect((await request(app).get(`/api/maps/${mapId}/notes`)).body).toHaveLength(0);

    // Audit writes are fire-and-forget; give them a moment.
    await new Promise((r) => setTimeout(r, 100));
    const { rows } = await db.query<{ action: string }>(`SELECT action FROM map_audit WHERE map_id = $1 ORDER BY id`, [mapId]);
    expect(rows.map((r) => r.action)).toEqual(['note.add', 'note.update', 'note.remove']);
  });

  it('refuses bad fields', async () => {
    const app = makeApp(me, 'full');
    const bad = [
      { kind: 'circle', x: 0, y: 0, w: 100, h: 100 },
      { kind: 'note', x: 'a', y: 0, w: 100, h: 100 },
      { kind: 'note', x: 0, y: 0, w: 5, h: 100 },
      { kind: 'note', x: 0, y: 0, w: 100, h: 100, color: 'url(x)' },
      { kind: 'note', x: 0, y: 0, w: 100, h: 100, text: 'x'.repeat(1001) },
      { kind: 'arrow', x: 0, y: 0, w: 3, h: 2 },
    ];
    for (const b of bad) expect((await request(app).post(`/api/maps/${mapId}/notes`).send(b)).status).toBe(400);
    // An arrow may point backwards.
    expect((await request(app).post(`/api/maps/${mapId}/notes`).send({ kind: 'arrow', x: 0, y: 0, w: -150, h: -40 })).status).toBe(201);
  });

  it('only for people who can write the map', async () => {
    const outsider = makeApp(other, 'full');
    expect((await request(outsider).get(`/api/maps/${mapId}/notes`)).status).toBe(404);
    expect((await request(outsider).post(`/api/maps/${mapId}/notes`).send({ kind: 'note', x: 0, y: 0, w: 100, h: 100 })).status).toBe(404);
    const keyed = express();
    keyed.use(express.json());
    keyed.use((req, _res, next) => {
      (req as express.Request & { session: Record<string, unknown> }).session =
        { userId: me, characterId: me, characterName: 'Pilot 900', role: 'full' };
      (req as express.Request & { apiAuth: unknown }).apiAuth = { apiScope: 'write', userId: me, characterId: me, characterName: 'Pilot 900', role: 'full' };
      next();
    });
    keyed.use('/api/maps', mapsRouter);
    const viaKey = await request(keyed).post(`/api/maps/${mapId}/notes`).send({ kind: 'note', x: 0, y: 0, w: 100, h: 100 });
    expect(viaKey.status).toBe(403);
  });

  it('caps the notes on a map', async () => {
    const app = makeApp(me, 'full');
    const vals = Array.from({ length: MAX_NOTES_PER_MAP }, (_, i) => `(gen_random_uuid(), '${mapId}', 'note', ${i}, 0, 100, 100)`).join(',');
    await db.query(`INSERT INTO map_notes (id, map_id, kind, x, y, w, h) VALUES ${vals}`);
    expect((await request(app).post(`/api/maps/${mapId}/notes`).send({ kind: 'note', x: 0, y: 0, w: 100, h: 100 })).status).toBe(409);
  });

  it('go with a map copy, an export (when picked), an import and a merge', async () => {
    const app = makeApp(me, 'full');
    await db.query(
      `INSERT INTO map_systems (id, map_id, eve_system_id, name, system_class, position_x, position_y) VALUES (gen_random_uuid(), $1, 31000005, 'J100001', 'c3', 0, 0)`, [mapId]);
    await request(app).post(`/api/maps/${mapId}/notes`).send({ kind: 'area', x: 0, y: 0, w: 300, h: 200, text: 'Staging', color: 'blue' });
    await request(app).post(`/api/maps/${mapId}/notes`).send({ kind: 'arrow', x: 10, y: 10, w: 100, h: 50, text: 'Out', color: 'red' });

    const copy = await request(app).post(`/api/maps/${mapId}/copy`).send({ name: 'C', include: { drawings: true } });
    expect(copy.status).toBe(201);
    expect((await request(app).get(`/api/maps/${copy.body.id}/notes`)).body).toHaveLength(2);
    const bare = await request(app).post(`/api/maps/${mapId}/copy`).send({ name: 'D', include: {} });
    expect((await request(app).get(`/api/maps/${bare.body.id}/notes`)).body).toHaveLength(0);

    const all = await request(app).get(`/api/maps/${mapId}/export`);
    expect(all.body.drawings).toHaveLength(2);
    const none = await request(app).get(`/api/maps/${mapId}/export?include=signatures`);
    expect(none.body.drawings).toHaveLength(0);

    // Import checks each one like a hand-made one: the bad colour is left out.
    const file = { ...all.body, drawings: [
      ...all.body.drawings.map((d: object) => ({ ...d, createdBy: 'Someone Else' })),
      { kind: 'note', x: 0, y: 0, w: 100, h: 100, color: 'url(x)' },
    ] };
    const imp = await request(app).post('/api/maps/import').send(file);
    expect(imp.status).toBe(201);
    const got = (await request(app).get(`/api/maps/${imp.body.id}/notes`)).body as { text: string; createdBy: string | null }[];
    expect(got.map((n) => n.text).sort()).toEqual(['Out', 'Staging']);
    // The file's names aren't taken: the importer is credited.
    const { rows: [u] } = await db.query<{ name: string }>(`SELECT character_name AS name FROM users WHERE id = $1`, [me]);
    expect(got.every((n) => n.createdBy === u.name)).toBe(true);

    // Merging the copy back adds nothing new: they are already there.
    const { rows: [dest] } = await db.query<{ id: string }>(`INSERT INTO maps (user_id, name) VALUES ($1, 'E') RETURNING id`, [me]);
    const m1 = await request(app).post(`/api/maps/${dest.id}/merge`).send({ sourceId: mapId });
    expect(m1.status).toBe(200);
    expect(m1.body.added.drawings).toBe(2);
    const m2 = await request(app).post(`/api/maps/${dest.id}/merge`).send({ sourceId: copy.body.id });
    expect(m2.body.added.drawings).toBe(0);
    const m3 = await request(app).post(`/api/maps/${dest.id}/merge`).send({ sourceId: mapId, include: { drawings: false } });
    expect(m3.body.added.drawings).toBe(0);
  });
});
