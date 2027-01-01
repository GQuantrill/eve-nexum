import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

// Mock config (real db) with a live-mutable override so we can put the install
// into corp+alliance restricted mode.
const state = vi.hoisted(() => ({ over: {} as Record<string, unknown> }));
vi.mock('../config.js', async (importActual) => {
  const base = (await importActual<typeof import('../config.js')>()).config as Record<string, unknown>;
  return { config: new Proxy({}, { get: (_t, k: string) => (k in state.over ? state.over[k] : base[k]) }) };
});
// Avoid ESI: the share-create endpoint resolves target names best-effort.
vi.mock('../services/entityNames.js', () => ({
  resolveEntityNames: vi.fn(async () => new Map()),
}));

import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { getMapAccess, requireMapContentWrite, mapsRouter } from './maps.js';
import { listVisibleMaps } from '../services/mapRead.js';

const dbReady = await ensureIntegrationDb();

interface U { id: number; characterId: number; corpId: number | null; allianceId: number | null; role: string }
async function mkUser(o: { characterId: number; corpId?: number | null; allianceId?: number | null; role?: string }): Promise<U> {
  const role = o.role ?? 'full';
  const id = await seedUser({ characterId: o.characterId, corpId: o.corpId ?? null, allianceId: o.allianceId ?? null, role });
  return { id, characterId: o.characterId, corpId: o.corpId ?? null, allianceId: o.allianceId ?? null, role };
}
// Minimal req/res doubles — getMapAccess/requireMapContentWrite read req.session
// via authUser and write to res.status().json().
const reqFor = (u: U) => ({ session: {
  userId: u.id, characterId: u.characterId, role: u.role,
  userCorpId: u.corpId, userAllianceId: u.allianceId, ownerId: null,
} }) as unknown as express.Request;
function fakeRes() {
  return { statusCode: 200, body: null as unknown,
           status(c: number) { this.statusCode = c; return this; },
           json(b: unknown) { this.body = b; return this; } };
}
const seedCorpMap = async (userId: number, corpId: number): Promise<string> =>
  (await db.query<{ id: string }>(`INSERT INTO maps (user_id, name, corp_id) VALUES ($1, 'Corp Map', $2) RETURNING id`, [userId, corpId])).rows[0].id;
const seedAllianceMap = async (userId: number, allianceId: number): Promise<string> =>
  (await db.query<{ id: string }>(`INSERT INTO maps (user_id, name, alliance_id) VALUES ($1, 'Ally Map', $2) RETURNING id`, [userId, allianceId])).rows[0].id;
const seedShare = (mapId: string, col: 'target_character_id' | 'target_corp_id' | 'target_alliance_id', targetId: number, canWrite: boolean, by: number) =>
  db.query(`INSERT INTO map_shares (map_id, ${col}, granted_by_user_id, can_write) VALUES ($1, $2, $3, $4)`, [mapId, targetId, by, canWrite]);

function makeApp(u: U) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { session: Record<string, unknown> }).session = {
      userId: u.id, characterId: u.characterId, role: u.role,
      userCorpId: u.corpId, userAllianceId: u.allianceId, ownerId: null,
    };
    next();
  });
  app.use('/api/maps', mapsRouter);
  return app;
}

describe.skipIf(!dbReady)('sharing corp/alliance maps (integration — real SQL)', () => {
  let owner: U, member: U, outsider: U, admin: U;
  beforeEach(async () => {
    await truncateAll();
    state.over = { corpMode: true, corpIds: [1000], allianceMode: true, allianceIds: [3000],
                   restrictedMode: true, corpMapShared: false, allianceMapShared: false };
    owner    = await mkUser({ characterId: 900, corpId: 1000, role: 'full' });
    member   = await mkUser({ characterId: 901, corpId: 1000, role: 'full' });
    outsider = await mkUser({ characterId: 902, corpId: 2000, role: 'full' });
    admin    = await mkUser({ characterId: 903, corpId: 1000, role: 'admin' });
  });

  it('an admin from another corp, given a share, cannot delete, reshare or read its link', async () => {
    const mapId = await seedCorpMap(owner.id, 1000);
    const otherAdmin = await mkUser({ characterId: 920, corpId: 2000, role: 'admin' });
    await seedShare(mapId, 'target_character_id', otherAdmin.characterId, true, owner.id);
    await db.query(`UPDATE maps SET share_token = gen_random_uuid(), share_expires_at = NOW() + interval '1 day' WHERE id = $1`, [mapId]);
    const app = makeApp(otherAdmin);

    await request(app).delete(`/api/maps/${mapId}`).expect(403);
    await request(app).post(`/api/maps/${mapId}/shares`).send({ kind: 'corp', targetId: 2000, canWrite: true }).expect(403);
    await request(app).get(`/api/maps/${mapId}/audit`).expect(403);
    const got = await request(app).get(`/api/maps/${mapId}`).expect(200);
    expect(got.body.shareToken).toBeUndefined();
    expect((await db.query(`SELECT 1 FROM maps WHERE id = $1`, [mapId])).rowCount).toBe(1);

    // The corp's own admin still sees the link.
    const own = await request(makeApp(admin)).get(`/api/maps/${mapId}`).expect(200);
    expect(typeof own.body.shareToken).toBe('string');
  });

  it('with corp maps visible across corps, another corp\'s admin still cannot delete or share one', async () => {
    state.over = { ...state.over, corpIds: [1000, 2000], corpMapShared: true };
    const mapId = await seedCorpMap(owner.id, 1000);
    const otherAdmin = await mkUser({ characterId: 921, corpId: 2000, role: 'admin' });
    expect((await getMapAccess(mapId, reqFor(otherAdmin)))?.accessKind).toBe('corp_member');
    const app = makeApp(otherAdmin);
    await request(app).delete(`/api/maps/${mapId}`).expect(403);
    await request(app).post(`/api/maps/${mapId}/share`).send({}).expect(403);
    expect((await db.query(`SELECT 1 FROM maps WHERE id = $1`, [mapId])).rowCount).toBe(1);
    // Its own corp's admin can.
    await request(makeApp(admin)).delete(`/api/maps/${mapId}`).expect(200);
  });

  it('a non-member has NO access to a corp map until it is shared', async () => {
    const mapId = await seedCorpMap(owner.id, 1000);
    expect(await getMapAccess(mapId, reqFor(outsider))).toBeNull();
  });

  it('a character share grants a non-member read access with the grant’s can_write', async () => {
    const mapId = await seedCorpMap(owner.id, 1000);
    await seedShare(mapId, 'target_character_id', outsider.characterId, false, owner.id);
    const access = await getMapAccess(mapId, reqFor(outsider));
    expect(access?.accessKind).toBe('shared');
    expect(access?.shareCanWrite).toBe(false);
  });

  it('a view-only share cannot write content; upgrading to edit lets it write', async () => {
    const mapId = await seedCorpMap(owner.id, 1000);
    await seedShare(mapId, 'target_character_id', outsider.characterId, false, owner.id);
    const ro = fakeRes();
    expect(await requireMapContentWrite(ro as unknown as express.Response, mapId, reqFor(outsider))).toBeNull();
    expect(ro.statusCode).toBe(403);

    await db.query(`UPDATE map_shares SET can_write = TRUE WHERE map_id = $1`, [mapId]);
    const rw = fakeRes();
    const acc = await requireMapContentWrite(rw as unknown as express.Response, mapId, reqFor(outsider));
    expect(acc?.accessKind).toBe('shared');
    expect(rw.statusCode).toBe(200);
  });

  it('an EDIT share still respects the recipient’s role — a readonly recipient cannot write', async () => {
    // Share to corp 2000 with edit; a readonly-role member of 2000 still can't
    // write (normal roles apply past the share), while a full-role member can.
    const mapId = await seedCorpMap(owner.id, 1000);
    await seedShare(mapId, 'target_corp_id', 2000, true, owner.id); // EDIT share to corp 2000
    const roMember = await mkUser({ characterId: 910, corpId: 2000, role: 'readonly' });

    // Read access is granted...
    const acc = await getMapAccess(mapId, reqFor(roMember));
    expect(acc?.accessKind).toBe('shared');
    expect(acc?.shareCanWrite).toBe(true);
    // ...but the readonly role blocks writing.
    const ro = fakeRes();
    expect(await requireMapContentWrite(ro as unknown as express.Response, mapId, reqFor(roMember))).toBeNull();
    expect(ro.statusCode).toBe(403);

    // The full-role outsider (also corp 2000) writes fine under the same share.
    const rw = fakeRes();
    expect(await requireMapContentWrite(rw as unknown as express.Response, mapId, reqFor(outsider))).not.toBeNull();
    expect(rw.statusCode).toBe(200);
  });

  it('a corp member keeps corp_member access (a view-only share must not downgrade it)', async () => {
    const mapId = await seedCorpMap(owner.id, 1000);
    await seedShare(mapId, 'target_corp_id', 1000, false, owner.id); // view-only share to own corp
    const access = await getMapAccess(mapId, reqFor(member));
    expect(access?.accessKind).toBe('corp_member');            // matched before the share branch
    const res = fakeRes();
    expect(await requireMapContentWrite(res as unknown as express.Response, mapId, reqFor(member))).not.toBeNull();
  });

  it('alliance maps accept shares too', async () => {
    const allyMap = await seedAllianceMap(owner.id, 3000);
    const allyOutsider = await mkUser({ characterId: 904, corpId: 2000, allianceId: 4000, role: 'full' });
    expect(await getMapAccess(allyMap, reqFor(allyOutsider))).toBeNull();
    await seedShare(allyMap, 'target_alliance_id', 4000, true, owner.id);
    const access = await getMapAccess(allyMap, reqFor(allyOutsider));
    expect(access?.accessKind).toBe('shared');
    expect(access?.shareCanWrite).toBe(true);
  });

  it('the shared corp map appears in the recipient’s visible map list, flagged sharedWithMe', async () => {
    const mapId = await seedCorpMap(owner.id, 1000);
    await seedShare(mapId, 'target_character_id', outsider.characterId, false, owner.id);
    const maps = await listVisibleMaps({
      userId: outsider.id, ownerId: null, userCorpId: outsider.corpId,
      userAllianceId: outsider.allianceId, callerChar: outsider.characterId,
    });
    const row = maps.find((m: { id: string }) => m.id === mapId);
    expect(row).toBeTruthy();
    expect((row as { sharedWithMe: boolean }).sharedWithMe).toBe(true);
  });

  it('only a corp admin can manage a corp map’s shares (requireShareAdmin)', async () => {
    const mapId = await seedCorpMap(owner.id, 1000);
    // A non-admin corp member is refused.
    const r1 = await request(makeApp(member)).post(`/api/maps/${mapId}/shares`).send({ kind: 'character', targetId: 902, canWrite: false });
    expect(r1.status).toBe(403);
    // An admin can, and can_write round-trips.
    const r2 = await request(makeApp(admin)).post(`/api/maps/${mapId}/shares`).send({ kind: 'character', targetId: 905, canWrite: false });
    expect(r2.status).toBe(201);
    expect(r2.body.canWrite).toBe(false);
  });
});

describe.skipIf(!dbReady)('sharing with an alliance on an open install (integration — real SQL)', () => {
  beforeEach(async () => {
    await truncateAll();
    state.over = { corpMode: false, corpIds: [], allianceMode: false, allianceIds: [], restrictedMode: false };
  });

  it('accepts an alliance share on a personal map, and lets only that alliance in', async () => {
    const owner = await mkUser({ characterId: 950, corpId: 1100, allianceId: 5000, role: 'full' });
    const ally = await mkUser({ characterId: 951, corpId: 1200, allianceId: 6000, role: 'full' });
    const stranger = await mkUser({ characterId: 952, corpId: 1300, allianceId: 7000, role: 'full' });
    const mapId = (await db.query<{ id: string }>(
      `INSERT INTO maps (user_id, name) VALUES ($1, 'Mine') RETURNING id`, [owner.id])).rows[0].id;

    const res = await request(makeApp(owner)).post(`/api/maps/${mapId}/shares`)
      .send({ kind: 'alliance', targetId: 6000, canWrite: false });
    expect(res.status).toBe(201);
    expect(res.body.kind).toBe('alliance');

    const access = await getMapAccess(mapId, reqFor(ally));
    expect(access?.accessKind).toBe('shared');
    expect(access?.shareCanWrite).toBe(false);
    expect(await getMapAccess(mapId, reqFor(stranger))).toBeNull();

    const maps = await listVisibleMaps({
      userId: ally.id, ownerId: null, userCorpId: ally.corpId,
      userAllianceId: ally.allianceId, callerChar: ally.characterId,
    });
    expect(maps.some((m: { id: string }) => m.id === mapId)).toBe(true);
  });
});

describe.skipIf(!dbReady)('share links that never expire (integration — real SQL)', () => {
  beforeEach(async () => {
    await truncateAll();
    state.over = { corpMode: false, corpIds: [], allianceMode: false, allianceIds: [], restrictedMode: false };
  });

  it('"Never" (0 hours) makes a link with no expiry that stays valid until revoked', async () => {
    const { lookupShareToken } = await import('./share.js');
    const owner = await mkUser({ characterId: 960, corpId: 1100, role: 'full' });
    const mapId = (await db.query<{ id: string }>(
      `INSERT INTO maps (user_id, name) VALUES ($1, 'Mine') RETURNING id`, [owner.id])).rows[0].id;

    const made = await request(makeApp(owner)).post(`/api/maps/${mapId}/share`).send({ expiryHours: 0 });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ noExpiry: true, expiresAt: null, expiryHours: 0 });
    const looked = await lookupShareToken(made.body.token);
    expect(looked).toMatchObject({ status: 'valid', noExpiry: true, expiresAt: null });

    // Replaced by a timed link: the flag goes with the old one.
    const timed = await request(makeApp(owner)).post(`/api/maps/${mapId}/share`).send({ expiryHours: 1 });
    expect(timed.body.noExpiry).toBe(false);
    expect((await lookupShareToken(made.body.token)).status).toBe('not_found');

    // An unknown value still falls back to a day, never to "Never".
    const odd = await request(makeApp(owner)).post(`/api/maps/${mapId}/share`).send({ expiryHours: 99999 });
    expect(odd.body).toMatchObject({ noExpiry: false, expiryHours: 24 });

    await request(makeApp(owner)).post(`/api/maps/${mapId}/share`).send({ expiryHours: 0 });
    await request(makeApp(owner)).delete(`/api/maps/${mapId}/share`).expect(200);
    const { rows } = await db.query<{ share_no_expiry: boolean; share_token: string | null }>(
      `SELECT share_no_expiry, share_token FROM maps WHERE id = $1`, [mapId]);
    expect(rows[0]).toEqual({ share_no_expiry: false, share_token: null });
  });
});
