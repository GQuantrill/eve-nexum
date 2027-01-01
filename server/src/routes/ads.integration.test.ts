import { describe, it, expect, beforeEach, vi } from 'vitest';

// A public install with ads and the wallet reader switched on, whatever the
// environment running the tests is.
vi.mock('../config.js', async (importActual) => {
  const base = (await importActual<typeof import('../config.js')>()).config as Record<string, unknown>;
  const iskMaps = { ...(base.iskMaps as object), enabled: true, corpId: 98000100, readerCharId: 90000100 };
  const ads = { enabled: true, priceIsk: 500_000_000, days: 30, freePriceIsk: 100_000_000, freeDays: 30, maxLive: 10 };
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
import { recordDonation } from '../services/iskDonations.js';
import { mapCapFor } from '../services/mapAllowance.js';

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
    expect(res.body.ads).toEqual([{ corpId: PAYER, name: 'Paying Corp', ticker: 'PAY', tagline: '', website: '' }]);
  });

  it('drops an advert once its 30 days are up', async () => {
    await pay(1, PAYER, 500_000_000, new Date(Date.now() - 31 * 86_400_000));
    const res = await request(member).get('/api/ads');
    expect(res.body.ads).toEqual([]);
  });

  it('lets a member apply before paying; the advert runs once paid and approved', async () => {
    const put = await request(member).put('/api/ads/mine').send({ tagline: '  Null-sec PvP,  join us ', website: 'paying.example.com/join' });
    expect(put.status).toBe(200);
    expect(put.body.pending).toBe('Null-sec PvP, join us');
    expect(put.body.pendingWebsite).toBe('https://paying.example.com/join');

    let mine = await request(member).get('/api/ads/mine');
    expect(mine.body.corpId).toBe(PAYER);
    expect(mine.body.corpName).toBe('Paying Corp');
    expect(mine.body.ad.pending).toBe('Null-sec PvP, join us');
    expect(mine.body.ad.pendingWebsite).toBe('https://paying.example.com/join');
    expect(mine.body.ad.until).toBeNull();

    // Applied, not paid: nothing on the banner.
    let list = await request(member).get('/api/ads');
    expect(list.body.ads).toEqual([]);

    // Approving needs the application the admin saw: a changed one is refused.
    const stale = await request(admin).post(`/api/admin/ads/${PAYER}/tagline`)
      .send({ action: 'approve', pending: 'Null-sec PvP, join us', pendingWebsite: 'https://other.example.com/' });
    expect(stale.status).toBe(409);
    const ok = await request(admin).post(`/api/admin/ads/${PAYER}/tagline`)
      .send({ action: 'approve', pending: 'Null-sec PvP, join us', pendingWebsite: 'https://paying.example.com/join' });
    expect(ok.status).toBe(200);

    await pay(1, PAYER, 500_000_000);
    list = await request(member).get('/api/ads');
    expect(list.body.ads).toEqual([{ corpId: PAYER, name: 'Paying Corp', ticker: 'PAY', tagline: 'Null-sec PvP, join us', website: 'https://paying.example.com/join' }]);
    mine = await request(member).get('/api/ads/mine');
    expect(mine.body.ad.pending).toBeNull();
  });

  it('refuses a website that is not a plain web address', async () => {
    for (const website of ['javascript:alert(1)', 'https://user:pw@example.com', 'ftp://example.com', 'localhost', 'http://10.0.0.1']) {
      const res = await request(member).put('/api/ads/mine').send({ tagline: 'Hi', website });
      expect(res.status, website).toBe(400);
    }
    expect((await request(member).put('/api/ads/mine').send({ tagline: '', website: '' })).status).toBe(400);
  });

  it('lets a member withdraw an application still waiting', async () => {
    await request(member).put('/api/ads/mine').send({ tagline: 'Hello' });
    expect((await request(member).delete('/api/ads/mine/pending')).status).toBe(200);
    const mine = await request(member).get('/api/ads/mine');
    expect(mine.body.ad.pending).toBeNull();
  });

  it('applies for the corp the pilot is in now, never the one they logged in with', async () => {
    corpNow.set(90000201, OTHER);
    const res = await request(member).put('/api/ads/mine').send({ tagline: 'Hello' });
    expect(res.status).toBe(200);
    const admins = await request(admin).get('/api/admin/ads');
    expect(admins.body.ads.map((a: { corpId: number }) => a.corpId)).toEqual([OTHER]);
    const mine = await request(member).get('/api/ads/mine');
    expect(mine.body.corpId).toBe(OTHER);
  });

  it("refuses an application when EVE can't say which corp the pilot is in", async () => {
    corpNow.delete(90000201);
    const res = await request(member).put('/api/ads/mine').send({ tagline: 'Hello' });
    expect(res.status).toBe(503);
  });

  it('hides the adverts for the whole account once it pays with Hide adverts on', async () => {
    await pay(1, PAYER, 500_000_000);
    const owner = (await db.query<{ id: number }>(`INSERT INTO owners DEFAULT VALUES RETURNING id`)).rows[0].id;
    await db.query(`UPDATE users SET owner_id = $1 WHERE character_id = 90000201`, [owner]);
    const capBefore = await mapCapFor(owner);

    let r = await request(member).get('/api/ads');
    expect(r.body.hidden).toBe(false);
    expect(r.body.adFree).toMatchObject({ on: false, until: null, priceIsk: 100_000_000, days: 30 });

    expect((await request(member).put('/api/ads/adfree').send({ on: 'yes' })).status).toBe(400);
    const on = await request(member).put('/api/ads/adfree').send({ on: true });
    expect(on.body.adFree.on).toBe(true);

    // The donation arrives (from the pilot's own wallet): ad-free time, not maps.
    await recordDonation({ id: 501, ref_type: 'player_donation', amount: 100_000_000, date: new Date().toISOString(), first_party_id: 90000201, second_party_id: 98000100 });
    r = await request(member).get('/api/ads');
    expect(r.body.hidden).toBe(true);
    expect(r.body.ads).toEqual([]);
    expect(await mapCapFor(owner)).toBe(capBefore);

    // Switched back, the next donation buys maps again; the ad-free time stays.
    await request(member).put('/api/ads/adfree').send({ on: false });
    await recordDonation({ id: 502, ref_type: 'player_donation', amount: 500_000_000, date: new Date().toISOString(), first_party_id: 90000201, second_party_id: 98000100 });
    const { rows } = await db.query<{ purpose: string }>(`SELECT purpose FROM isk_donations ORDER BY journal_id`);
    expect(rows.map((x) => x.purpose)).toEqual(['adfree', 'maps']);
    r = await request(member).get('/api/ads');
    expect(r.body.hidden).toBe(true);
  });

  it('lets the Reason say what a donation is for, over the switch', async () => {
    const owner = (await db.query<{ id: number }>(`INSERT INTO owners DEFAULT VALUES RETURNING id`)).rows[0].id;
    await db.query(`UPDATE users SET owner_id = $1 WHERE character_id = 90000201`, [owner]);
    const give = (id: number, reason: string) => recordDonation({ id, ref_type: 'player_donation', amount: 100_000_000,
      date: new Date().toISOString(), first_party_id: 90000201, second_party_id: 98000100, reason });
    await give(601, ' Ad-Free! ');          // switch off, word says ad-free
    await request(member).put('/api/ads/adfree').send({ on: true });
    await give(602, 'maps');                // switch on, word says maps
    await give(603, 'thanks o7');           // no word: the switch
    const { rows } = await db.query<{ purpose: string }>(`SELECT purpose FROM isk_donations ORDER BY journal_id`);
    expect(rows.map((x) => x.purpose)).toEqual(['adfree', 'maps', 'adfree']);
    expect((await request(member).get('/api/ads')).body.hidden).toBe(true);
  });

  it('lets an admin correct the tagline and website showing, with the same checks', async () => {
    await pay(1, PAYER, 500_000_000);
    await request(member).put('/api/ads/mine').send({ tagline: 'Null-sec PvP, jion us', website: 'paying.example.com' });
    await request(admin).post(`/api/admin/ads/${PAYER}/tagline`)
      .send({ action: 'approve', pending: 'Null-sec PvP, jion us', pendingWebsite: 'https://paying.example.com/' });

    const bad = await request(admin).post(`/api/admin/ads/${PAYER}/tagline`)
      .send({ action: 'edit', tagline: 'Fine', website: 'javascript:alert(1)' });
    expect(bad.status).toBe(400);
    const blank = await request(admin).post(`/api/admin/ads/${PAYER}/tagline`)
      .send({ action: 'edit', tagline: '   ', website: '' });
    expect(blank.status).toBe(400);
    const byMember = await request(member).post(`/api/admin/ads/${PAYER}/tagline`)
      .send({ action: 'edit', tagline: 'Mine now', website: '' });
    expect(byMember.status).toBe(403);

    const ok = await request(admin).post(`/api/admin/ads/${PAYER}/tagline`)
      .send({ action: 'edit', tagline: ' Null-sec PvP,  join us ', website: 'join.example.com/pvp' });
    expect(ok.status).toBe(200);
    const list = await request(member).get('/api/ads');
    expect(list.body.ads[0]).toMatchObject({ tagline: 'Null-sec PvP, join us', website: 'https://join.example.com/pvp' });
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
