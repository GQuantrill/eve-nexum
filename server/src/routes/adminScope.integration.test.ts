import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

// A corp admin on a multi-corp install acts on their own corp only; and
// OPEN_LOGIN_ROLE=full lowers left-over admins on an open install.
const state = vi.hoisted(() => ({ over: {} as Record<string, unknown>, session: {} as Record<string, unknown> }));
vi.mock('../config.js', async (importActual) => {
  const base = (await importActual<typeof import('../config.js')>()).config as Record<string, unknown>;
  return { config: new Proxy({}, { get: (_t, k: string) => (k in state.over ? state.over[k] : base[k]) }) };
});

import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { adminRouter } from './admin.js';
import { applyOpenLoginRole } from '../services/openRoles.js';

const dbReady = await ensureIntegrationDb();

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { session: Record<string, unknown> }).session = { ...state.session };
    next();
  });
  app.use('/api/admin', adminRouter);
  return app;
}

describe.skipIf(!dbReady)('admin actions stay in the admin\'s org (integration)', () => {
  let app: express.Express;
  let mine: number, theirs: number, theirMap: string, myMap: string;

  beforeEach(async () => {
    await truncateAll();
    state.over = { corpMode: true, allianceMode: false, corpIds: [1000, 2000], allianceIds: [], restrictedMode: true, adminCharId: 1 };
    const adminId = await seedUser({ characterId: 777, corpId: 1000, role: 'admin' });
    mine   = await seedUser({ characterId: 778, corpId: 1000, role: 'full' });
    theirs = await seedUser({ characterId: 779, corpId: 2000, role: 'full' });
    theirMap = (await db.query<{ id: string }>(`INSERT INTO maps (user_id, name, corp_id) VALUES ($1, 'B', 2000) RETURNING id`, [theirs])).rows[0].id;
    myMap    = (await db.query<{ id: string }>(`INSERT INTO maps (user_id, name, corp_id) VALUES ($1, 'A', 1000) RETURNING id`, [mine])).rows[0].id;
    state.session = { userId: adminId, characterId: 777, userCorpId: 1000, userAllianceId: null };
    app = makeApp();
  });

  it('cannot block, unblock or change the role of another corp\'s member', async () => {
    await request(app).post(`/api/admin/users/${theirs}/block`).expect(404);
    await request(app).post(`/api/admin/users/${theirs}/unblock`).expect(404);
    await request(app).patch(`/api/admin/users/${theirs}/role`).send({ role: 'readonly' }).expect(404);
    const { rows } = await db.query(`SELECT blocked, role FROM users WHERE id = $1`, [theirs]);
    expect(rows[0]).toMatchObject({ blocked: false, role: 'full' });
    // Their own corp's member: allowed.
    await request(app).post(`/api/admin/users/${mine}/block`).expect(200);
  });

  it('cannot lock, unlock or delete another corp\'s map', async () => {
    await request(app).post(`/api/admin/maps/${theirMap}/lock`).expect(404);
    await request(app).delete(`/api/admin/maps/${theirMap}`).expect(404);
    expect((await db.query(`SELECT 1 FROM maps WHERE id = $1`, [theirMap])).rowCount).toBe(1);
    await request(app).post(`/api/admin/maps/${myMap}/lock`).expect(200);
  });
});

describe.skipIf(!dbReady)('OPEN_LOGIN_ROLE on an open install (integration)', () => {
  beforeEach(async () => { await truncateAll(); });

  it('lowers every admin but ADMIN_CHAR_ID when set to full', async () => {
    state.over = { restrictedMode: false, openLoginRole: 'full', adminCharId: 500 };
    const boss  = await seedUser({ characterId: 500, role: 'admin' });
    const other = await seedUser({ characterId: 501, role: 'admin' });
    const sid = async (userId: number) => {
      const id = `s-${userId}`;
      await db.query(`INSERT INTO sessions (sid, sess, expire) VALUES ($1, $2::json, NOW() + INTERVAL '1 day')`,
        [id, JSON.stringify({ userId, role: 'admin', characterId: userId })]);
      return id;
    };
    const bossSid = await sid(boss), otherSid = await sid(other);
    expect(await applyOpenLoginRole()).toBe(1);
    const roles = (await db.query<{ id: number; role: string }>(`SELECT id, role FROM users`)).rows;
    expect(roles.find((r) => r.id === boss)?.role).toBe('admin');
    expect(roles.find((r) => r.id === other)?.role).toBe('full');
    // Still logged in, with the new role in the session; the boss untouched.
    const sess = async (id: string) =>
      (await db.query<{ sess: Record<string, unknown> }>(`SELECT sess FROM sessions WHERE sid = $1`, [id])).rows[0]?.sess;
    expect(await sess(otherSid)).toEqual({ userId: other, role: 'full', characterId: other });
    expect((await sess(bossSid))?.role).toBe('admin');
  });

  it('puts right a session left saying admin by an earlier run', async () => {
    state.over = { restrictedMode: false, openLoginRole: 'full', adminCharId: 500 };
    const other = await seedUser({ characterId: 501, role: 'full' }); // already lowered
    await db.query(`INSERT INTO sessions (sid, sess, expire) VALUES ('left', $1::json, NOW() + INTERVAL '1 day')`,
      [JSON.stringify({ userId: other, role: 'admin' })]);
    expect(await applyOpenLoginRole()).toBe(0);
    const { rows } = await db.query<{ sess: { role: string } }>(`SELECT sess FROM sessions WHERE sid = 'left'`);
    expect(rows[0].sess.role).toBe('full');
  });

  it('changes nothing by default', async () => {
    state.over = { restrictedMode: false, openLoginRole: 'admin', adminCharId: 500 };
    await seedUser({ characterId: 501, role: 'admin' });
    expect(await applyOpenLoginRole()).toBe(0);
  });
});
