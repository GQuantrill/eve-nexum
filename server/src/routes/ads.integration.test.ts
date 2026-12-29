import { describe, it, expect, beforeEach, vi } from 'vitest';

// A public install with ads and the wallet reader switched on, whatever the
// environment running the tests is.
vi.mock('../config.js', async (importActual) => {
  const base = (await importActual<typeof import('../config.js')>()).config as Record<string, unknown>;
  const iskMaps = { ...(base.iskMaps as object), enabled: true, corpId: 98000100, readerCharId: 90000100 };
  const ads = { enabled: true, priceIsk: 500_000_000, days: 30 };
  return { config: new Proxy({}, { get: (_t, k: string) => (k === 'iskMaps' ? iskMaps : k === 'ads' ? ads : base[k]) }) };
});
// No real ESI: every corp looked up is "Paying Corp [PAY]".
// Each character's corp as EVE has it now (characters/affiliation); a
// character missing from it is one EVE can't say about.
const corpNow = new Map<number, number>();
vi.mock('../utils/esi.js', () => ({
  esiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/characters/affiliation/')) {
      const ids = JSON.parse(String(init?.body ?? '[]')) as number[];
      return new Response(JSON.stringify(ids.filter((id) => corpNow.has(id))
        .map((id) => ({ character_id: id, corporation_id: corpNow.get(id) }))), { status: 200 });
    }
    return new Response(JSON.stringify({ name: 'Paying Corp', ticker: 'PAY' }), { status: 200 });
  }),
}));

import express from 'express';
import request from 'supertest';
import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { adsRouter, forgetCorpsSeen } from './ads.js';
import { adminRouter } from './admin.js';
import { recordAdPayment, fillAdNames, invalidateAdsCache } from '../services/corpAds.js';

const dbReady = await ensureIntegrationDb();

const PAYER = 98000200;
const OTHER = 98000300;

function makeApp(userId: number, characterId: number, corpId: number | null) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { session: Record<string, unknown> }).session = {
      userId, characterId, role: 'full', userCorpId: corpId, userAllianceId: null,
    };
    next();
  });
  app.use('/api/ads', adsRouter);
  app.use('/api/admin', adminRouter);
  return app;
}

async function pay(journalId: number, corpId: number, amount: number, date = new Date()) {
  await recordAdPayment({
    id: journalId, ref_type: 'corporation_account_withdrawal', amount,
    date: date.toISOString(), first_party_id: corpId, second_party_id: 98000100,
  });
  await fillAdNames();
}

describe.skipIf(!dbReady)('corp adverts', () => {
  let member: express.Express, outsider: express.Express, admin: express.Express;

  beforeEach(async () => {
    await truncateAll();
    invalidateAdsCache();
    forgetCorpsSeen();
    corpNow.clear();
    corpNow.set(90000201, PAYER);
    corpNow.set(90000301, OTHER);
    const m = await seedUser({ characterId: 90000201, role: 'full' });
    const o = await seedUser({ characterId: 90000301, role: 'full' });
    const a = await seedUser({ characterId: 90000401, role: 'admin' });
    member = makeApp(m, 90000201, PAYER);
    outsider = makeApp(o, 90000301, OTHER);
    admin = makeApp(a, 90000401, null);
  });

  it('lists nothing until a corp has paid in full', async () => {
    await pay(1, PAYER, 300_000_000);
    const res = await request(member).get('/api/ads');
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.ads).toEqual([]);
    expect(res.body.priceIsk).toBe(500_000_000);
  });

  it('shows a corp that has paid, and counts the same journal entry once', async () => {
    await pay(1, PAYER, 500_000_000);
    await pay(1, PAYER, 500_000_000);
    const { rows } = await db.query(`SELECT * FROM corp_ad_payments`);
    expect(rows).toHaveLength(1);
    const res = await request(member).get('/api/ads');
    expect(res.body.ads).toEqual([{ corpId: PAYER, name: 'Paying Corp', ticker: 'PAY', tagline: '' }]);
  });

  it('drops an advert once its 30 days are up', async () => {
    await pay(1, PAYER, 500_000_000, new Date(Date.now() - 31 * 86_400_000));
    const res = await request(member).get('/api/ads');
    expect(res.body.ads).toEqual([]);
  });

  it('lets a member suggest a tagline, which shows only once an admin approves it', async () => {
    await pay(1, PAYER, 500_000_000);
    const put = await request(member).put('/api/ads/mine/tagline').send({ tagline: '  Null-sec PvP,  join us ' });
    expect(put.status).toBe(200);
    expect(put.body.pending).toBe('Null-sec PvP, join us');

    let list = await request(member).get('/api/ads');
    expect(list.body.ads[0].tagline).toBe('');

    const mine = await request(member).get('/api/ads/mine');
    expect(mine.body.ad.pending).toBe('Null-sec PvP, join us');

    // Approving needs the tagline the admin saw: a changed one is refused.
    const stale = await request(admin).post(`/api/admin/ads/${PAYER}/tagline`).send({ action: 'approve', pending: 'Something else' });
    expect(stale.status).toBe(409);
    const ok = await request(admin).post(`/api/admin/ads/${PAYER}/tagline`).send({ action: 'approve', pending: 'Null-sec PvP, join us' });
    expect(ok.status).toBe(200);
    list = await request(member).get('/api/ads');
    expect(list.body.ads[0].tagline).toBe('Null-sec PvP, join us');
  });

  it('refuses a tagline from a corp with no advert', async () => {
    await pay(1, PAYER, 500_000_000);
    const res = await request(outsider).put('/api/ads/mine/tagline').send({ tagline: 'Hello' });
    expect(res.status).toBe(403);
  });

  it('refuses a pilot who has left the corp since logging in', async () => {
    await pay(1, PAYER, 500_000_000);
    corpNow.set(90000201, OTHER);
    const res = await request(member).put('/api/ads/mine/tagline').send({ tagline: 'Hello' });
    expect(res.status).toBe(403);
    const mine = await request(member).get('/api/ads/mine');
    expect(mine.body.corpId).toBe(OTHER);
  });

  it("refuses a tagline when EVE can't say which corp the pilot is in", async () => {
    await pay(1, PAYER, 500_000_000);
    corpNow.delete(90000201);
    const res = await request(member).put('/api/ads/mine/tagline').send({ tagline: 'Hello' });
    expect(res.status).toBe(503);
  });

  it('keeps admin actions for admins', async () => {
    await pay(1, PAYER, 500_000_000);
    const res = await request(member).post(`/api/admin/ads/${PAYER}/suspend`).send({ suspended: true });
    expect(res.status).toBe(403);
  });

  it('takes a suspended advert off the banner, and a grant puts a corp on', async () => {
    await pay(1, PAYER, 500_000_000);
    await request(admin).post(`/api/admin/ads/${PAYER}/suspend`).send({ suspended: true });
    let list = await request(member).get('/api/ads');
    expect(list.body.ads).toEqual([]);

    const g = await request(admin).post('/api/admin/ads/grant').send({ corpId: OTHER });
    expect(g.status).toBe(200);
    list = await request(member).get('/api/ads');
    expect(list.body.ads.map((a: { corpId: number }) => a.corpId)).toEqual([OTHER]);

    const all = await request(admin).get('/api/admin/ads');
    expect(all.body.ads).toHaveLength(2);
  });
});
