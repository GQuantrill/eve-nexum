import { db } from '../db.js';
import { config } from '../config.js';
import { esiFetch } from '../utils/esi.js';
import { createLogger } from '../utils/logger.js';
import type { JournalEntry } from './iskDonations.js';

const log = createLogger('corp-ads');

/**
 * Corp adverts: a corp pays from its corp wallet to the ISK-for-maps corp, and
 * gets config.ads.days of adverts in the banner per config.ads.priceIsk.
 *
 * The ISK-for-maps wallet reader already polls that corp's journal, so ads ride
 * on it: a corp-to-corp transfer shows up as `corporation_account_withdrawal`
 * with the PAYING corp as first party. Pilot donations are `player_donation`
 * and stay with maps, so the two can never be confused.
 */
export function adsOn(): boolean {
  return config.ads.enabled
    && config.iskMaps.enabled
    && config.iskMaps.corpId > 0
    && config.iskMaps.readerCharId > 0;
}

/** The longest tagline a corp may set. Short enough for the banner. */
export const TAGLINE_MAX = 80;

export const DAY_MS = 24 * 60 * 60 * 1000;

export interface AdPayment { amount: number; at: Date }

/**
 * How long an advert runs, from its payments. Payments add up, as they do for
 * maps: 300m then 200m buys one block. Each full block runs `days` from when it
 * was bought, or from the end of the run before it if that is still going, so
 * paying early never wastes days.
 *
 * Returns when the run ends (null if nothing was ever bought) and the ISK left
 * over towards the next block.
 */
export function adRun(payments: AdPayment[], price: number, days: number): { until: Date | null; balance: number } {
  const sorted = [...payments].sort((a, b) => a.at.getTime() - b.at.getTime());
  let until: number | null = null;
  let balance = 0;
  for (const p of sorted) {
    balance += p.amount;
    while (balance >= price) {
      const start = Math.max(until ?? 0, p.at.getTime());
      until = start + days * DAY_MS;
      balance -= price;
    }
  }
  return { until: until == null ? null : new Date(until), balance };
}

/** How one corp's adverts fall in the schedule (scheduleAds). */
export interface AdSlotPlan {
  /** In the rotation now. */
  live: boolean;
  /** Paid, waiting for a spot. */
  queued: boolean;
  /** When a waiting corp's run is expected to start (no new payments). */
  startsAt: Date | null;
  /** When the current or next run ends (the last one, if over). */
  until: Date | null;
  /** ISK paid towards the next block. */
  balance: number;
}

/**
 * Who is in the banner when, with at most `maxLive` adverts running at once.
 *
 * Each full block a corp pays for adds `days` of advert time to its account.
 * That time only counts down while the corp is in the rotation, so a corp
 * waiting for a spot loses nothing. Spots are first come, first served: a corp
 * joins the queue when it has time to run and none left over, and keeps its
 * spot until its time is used up (nobody is pushed out mid-run). Paying more
 * while running just runs on.
 *
 * Worked out from the payments alone, played forward from the first one and
 * on past `now` with no new payments, so a waiting corp's start can be told.
 */
export function scheduleAds(
  byCorp: Map<number, AdPayment[]>, price: number, days: number, maxLive: number, now: number,
): Map<number, AdSlotPlan> {
  const events: Array<{ corp: number; amount: number; at: number }> = [];
  for (const [corp, list] of byCorp) for (const p of list) events.push({ corp, amount: p.amount, at: p.at.getTime() });
  events.sort((a, b) => a.at - b.at || a.corp - b.corp);

  interface St { left: number; balance: number; waitingSince: number | null; live: boolean; runs: Array<[number, number]>; paidToNow: number }
  const st = new Map<number, St>();
  for (const corp of byCorp.keys()) st.set(corp, { left: 0, balance: 0, waitingSince: null, live: false, runs: [], paidToNow: 0 });
  const span = days * DAY_MS;

  let i = 0;
  let t = events.length ? events[0].at : 0;
  let liveCount = 0;
  // Bounded: every turn either uses up a payment or ends someone's run.
  for (let guard = 0; guard < 1_000_000; guard++) {
    while (i < events.length && events[i].at <= t) {
      const e = events[i++];
      const s = st.get(e.corp)!;
      s.balance += e.amount;
      if (e.at <= now) s.paidToNow = s.balance;
      while (s.balance >= price) {
        if (s.left <= 0 && !s.live) s.waitingSince = e.at;
        s.left += span;
        s.balance -= price;
        if (e.at <= now) s.paidToNow = s.balance;
      }
    }
    // Runs that are used up end; free spots go to whoever has waited longest.
    for (const s of st.values()) {
      if (s.live && s.left <= 0) { s.live = false; s.runs[s.runs.length - 1][1] = t; liveCount--; }
    }
    if (liveCount < maxLive) {
      const waiting = [...st.entries()]
        .filter(([, s]) => !s.live && s.left > 0)
        .sort(([ca, a], [cb, b]) => (a.waitingSince ?? 0) - (b.waitingSince ?? 0) || ca - cb);
      for (const [, s] of waiting) {
        if (liveCount >= maxLive) break;
        s.live = true; s.waitingSince = null; s.runs.push([t, t]); liveCount++;
      }
    }
    const next = i < events.length ? events[i].at : Infinity;
    if (liveCount === 0) {
      if (next === Infinity) break;
      t = next;
      continue;
    }
    let dt = next - t;
    for (const s of st.values()) if (s.live) dt = Math.min(dt, s.left);
    for (const s of st.values()) if (s.live) s.left -= dt;
    t += dt;
  }

  const out = new Map<number, AdSlotPlan>();
  for (const [corp, s] of st) {
    const cur = s.runs.find(([a, b]) => a <= now && now < b);
    const nextRun = s.runs.find(([a]) => a > now);
    const last = s.runs.filter(([, b]) => b <= now).pop();
    out.set(corp, {
      live: !!cur,
      queued: !cur && !!nextRun,
      startsAt: !cur && nextRun ? new Date(nextRun[0]) : null,
      until: cur ? new Date(cur[1]) : nextRun ? new Date(nextRun[1]) : last ? new Date(last[1]) : null,
      balance: s.paidToNow,
    });
  }
  return out;
}

/**
 * Tidy a tagline a member typed: control characters out, runs of whitespace to
 * one space, trimmed, cut to TAGLINE_MAX. React prints it as text, never HTML,
 * and an admin reads it before it shows, so this is about neatness.
 */
export function cleanTagline(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...s].slice(0, TAGLINE_MAX).join('');
}

/** The longest website address a corp may give. */
export const WEBSITE_MAX = 200;

/**
 * Check a website a member typed: '' for none, the address to store, or null
 * if it isn't one. Only http(s), never with a user name or password in it, and
 * a real host name. A bare "example.com" gets https:// in front. An admin
 * looks at it before it goes on the banner, which links to it with
 * rel="noopener noreferrer nofollow sponsored".
 */
export function cleanWebsite(raw: unknown): string | null {
  if (raw == null) return '';
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return '';
  if (s.length > WEBSITE_MAX || /\s/.test(s)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  let u: URL;
  try { u = new URL(withScheme); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname;
  if (!host.includes('.') || host.endsWith('.') || /^[\d.]+$/.test(host) || host.startsWith('[')) return null;
  return u.href.length > WEBSITE_MAX ? null : u.href;
}

interface CorpInfo { name: string; ticker: string }

/** Name and ticker from ESI. null if the id isn't a corporation at all. */
async function corpInfo(corpId: number): Promise<CorpInfo | null | 'failed'> {
  try {
    const r = await esiFetch(`https://esi.evetech.net/v5/corporations/${corpId}/`);
    if (r.status === 404 || r.status === 400) return null;
    if (!r.ok) return 'failed';
    const d = await r.json() as { name?: string; ticker?: string };
    return d.name ? { name: d.name, ticker: d.ticker ?? '' } : null;
  } catch {
    return 'failed';
  }
}

/** Whether a journal entry is a corp paying the ISK-for-maps corp. */
export function isCorpPayment(e: JournalEntry): boolean {
  return e.ref_type === 'corporation_account_withdrawal'
    && e.second_party_id === config.iskMaps.corpId
    && !!e.first_party_id
    && e.first_party_id !== config.iskMaps.corpId
    && !!e.amount && e.amount > 0;
}

/**
 * Record one corp payment. ON CONFLICT DO NOTHING against ESI's journal id makes
 * re-reading the hourly-cached page harmless. The corp's name and ticker are
 * stored with it so the banner never waits on ESI; if ESI is down they are
 * filled in on a later poll.
 */
export async function recordAdPayment(e: JournalEntry): Promise<void> {
  const corpId = e.first_party_id!;
  const ins = await db.query(
    `INSERT INTO corp_ad_payments (journal_id, corp_id, amount, reason, occurred_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (journal_id) DO NOTHING`,
    [e.id, corpId, e.amount ?? 0, (e.reason ?? '').slice(0, 500), e.date],
  );
  await db.query(
    `INSERT INTO corp_ads (corp_id) VALUES ($1) ON CONFLICT (corp_id) DO NOTHING`, [corpId],
  );
  if (ins.rowCount) {
    log.info(`advert payment of ${e.amount} ISK from corp ${corpId}`);
    invalidateAdsCache();
  }
}

/** Fill in names for advertisers that don't have one yet (ESI was down). */
export async function fillAdNames(): Promise<void> {
  const { rows } = await db.query<{ corp_id: number }>(
    `SELECT corp_id FROM corp_ads WHERE name = '' LIMIT 20`,
  );
  for (const r of rows) {
    const info = await corpInfo(r.corp_id);
    if (info && info !== 'failed') {
      await db.query(`UPDATE corp_ads SET name = $1, ticker = $2 WHERE corp_id = $3`,
        [info.name, info.ticker, r.corp_id]);
      invalidateAdsCache();
    }
  }
}

export interface AdRow {
  corpId: number;
  name: string;
  ticker: string;
  tagline: string;
  website: string;
  pending: string | null;
  pendingWebsite: string | null;
  pendingBy: number | null;
  pendingAt: string | null;
  suspended: boolean;
  firstPaidAt: string | null;
  totalIsk: number;
  until: string | null;
  balance: number;
  /** In the rotation now. */
  live: boolean;
  /** Paid, waiting for one of the config.ads.maxLive spots. */
  queued: boolean;
  startsAt: string | null;
}

/** Every corp that has applied or paid, with its run worked out. */
export async function allAds(): Promise<AdRow[]> {
  const { rows: ads } = await db.query<{
    corp_id: number; name: string; ticker: string; tagline: string; website: string;
    tagline_pending: string | null; website_pending: string | null; tagline_pending_by: number | null;
    tagline_pending_at: Date | null; suspended: boolean;
  }>(`SELECT corp_id, name, ticker, tagline, website, tagline_pending, website_pending,
             tagline_pending_by, tagline_pending_at, suspended FROM corp_ads`);
  if (ads.length === 0) return [];
  const byCorp = await paymentsByCorp();
  const plan = scheduleAds(byCorp, config.ads.priceIsk, config.ads.days, config.ads.maxLive, Date.now());
  return ads.map((a) => {
    const list = byCorp.get(a.corp_id) ?? [];
    const run = plan.get(a.corp_id);
    return {
      corpId:      a.corp_id,
      name:        a.name,
      ticker:      a.ticker,
      tagline:     a.tagline,
      website:     a.website,
      pending:     a.tagline_pending,
      pendingWebsite: a.tagline_pending == null ? null : a.website_pending ?? '',
      pendingBy:   a.tagline_pending_by,
      pendingAt:   a.tagline_pending_at?.toISOString() ?? null,
      suspended:   a.suspended,
      firstPaidAt: list[0]?.at.toISOString() ?? null,
      totalIsk:    list.reduce((s, p) => s + p.amount, 0),
      until:       run?.until?.toISOString() ?? null,
      balance:     run?.balance ?? 0,
      live:        run?.live ?? false,
      queued:      run?.queued ?? false,
      startsAt:    run?.startsAt?.toISOString() ?? null,
    };
  });
}

async function paymentsByCorp(): Promise<Map<number, AdPayment[]>> {
  const { rows: pays } = await db.query<{ corp_id: number; amount: string; occurred_at: Date }>(
    `SELECT corp_id, amount, occurred_at FROM corp_ad_payments ORDER BY occurred_at`,
  );
  const byCorp = new Map<number, AdPayment[]>();
  for (const p of pays) {
    const list = byCorp.get(p.corp_id) ?? [];
    list.push({ amount: Number(p.amount), at: new Date(p.occurred_at) });
    byCorp.set(p.corp_id, list);
  }
  return byCorp;
}

export interface AdSpots {
  /** Most adverts running at once. */
  max: number;
  /** Running now. */
  live: number;
  /** Paid and waiting for a spot. */
  waiting: number;
  /** When a corp paying now would start (null: straight away). */
  newcomerStartsAt: string | null;
}

/** How full the rotation is, and when a corp paying now would get a spot. */
export async function adSpots(now = Date.now()): Promise<AdSpots> {
  const byCorp = await paymentsByCorp();
  const plan = scheduleAds(byCorp, config.ads.priceIsk, config.ads.days, config.ads.maxLive, now);
  let live = 0, waiting = 0;
  for (const p of plan.values()) { if (p.live) live++; else if (p.queued) waiting++; }
  // A made-up corp paying one block now: where it would land.
  const NEW = -1;
  const withNew = new Map(byCorp);
  withNew.set(NEW, [{ amount: config.ads.priceIsk, at: new Date(now) }]);
  const mine = scheduleAds(withNew, config.ads.priceIsk, config.ads.days, config.ads.maxLive, now).get(NEW);
  return { max: config.ads.maxLive, live, waiting, newcomerStartsAt: mine?.queued ? mine.startsAt?.toISOString() ?? null : null };
}

export interface PublicAd { corpId: number; name: string; ticker: string; tagline: string; website: string }

let cache: { at: number; ads: PublicAd[] } | null = null;
const CACHE_MS = 60_000;

export function invalidateAdsCache(): void { cache = null; }

/**
 * The adverts the banner cycles: running, not suspended, named. Oldest
 * advertiser first, so the order is stable from one minute to the next and
 * every client shows the same corp at the same time. Cached a minute: every
 * open app asks for this.
 */
export async function liveAds(now = Date.now()): Promise<PublicAd[]> {
  if (cache && now - cache.at < CACHE_MS) return cache.ads;
  const ads = (await allAds())
    .filter((a) => !a.suspended && a.name && a.live)
    .sort((a, b) => (a.firstPaidAt ?? '').localeCompare(b.firstPaidAt ?? '') || a.corpId - b.corpId)
    .map((a) => ({ corpId: a.corpId, name: a.name, ticker: a.ticker, tagline: a.tagline, website: a.website }));
  cache = { at: now, ads };
  return ads;
}

export interface AdFree {
  /** The account's donations go to hiding adverts (not maps) while this is on. */
  on: boolean;
  /** Adverts hidden until then (null: never bought). */
  until: string | null;
  /** ISK given towards the next block. */
  balance: number;
}

/** An account's time without adverts, from its 'adfree' donations. */
export async function adFreeFor(ownerId: number | null): Promise<AdFree> {
  if (ownerId == null) return { on: false, until: null, balance: 0 };
  const { rows } = await db.query<{ donate_for: string | null }>(
    `SELECT donate_for FROM owners WHERE id = $1`, [ownerId]);
  const { rows: pays } = await db.query<{ amount: string; occurred_at: Date }>(
    `SELECT amount, occurred_at FROM isk_donations
      WHERE owner_id = $1 AND purpose = 'adfree' ORDER BY occurred_at`, [ownerId]);
  const run = adRun(pays.map((p) => ({ amount: Number(p.amount), at: new Date(p.occurred_at) })),
    config.ads.freePriceIsk, config.ads.freeDays);
  return { on: rows[0]?.donate_for === 'adfree', until: run.until?.toISOString() ?? null, balance: run.balance };
}

/** Choose what the account's donations buy from now on. */
export async function setDonateFor(ownerId: number, adFree: boolean): Promise<void> {
  await db.query(`UPDATE owners SET donate_for = $1 WHERE id = $2`, [adFree ? 'adfree' : 'maps', ownerId]);
}
