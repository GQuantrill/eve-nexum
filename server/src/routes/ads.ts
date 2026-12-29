import { Router } from 'express';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { createLogger } from '../utils/logger.js';
import { resolveEntityNames } from '../services/entityNames.js';
import { adsOn, allAds, cleanTagline, cleanWebsite, fillAdNames, invalidateAdsCache, liveAds, adFreeFor, setDonateFor, adSpots, TAGLINE_MAX, WEBSITE_MAX } from '../services/corpAds.js';
import { resolveOwnerId } from '../utils/owner.js';
import { fetchAffiliations } from '../services/accessRevalidate.js';
import { refreshSessionAffiliation } from '../utils/sessionInvalidate.js';
import type { Request } from 'express';

// Corp adverts for members: what the banner cycles, and the caller's own corp's
// advert (how long it runs, and suggesting a tagline). See services/corpAds.ts.
//
// Everything is answered with { enabled: false } when ads are off, which is
// every corp and alliance install and any public one that hasn't opted in.
const log = createLogger('ads');
export const adsRouter = Router();
adsRouter.use(requireAuth);

/** Seconds each slot of the banner shows for. The client cycles on the clock. */
const SLOT_SECONDS = 60;

let recipient: { at: number; name: string | null } | null = null;
async function recipientName(): Promise<string | null> {
  if (recipient && Date.now() - recipient.at < 60 * 60_000) return recipient.name;
  const names = await resolveEntityNames([config.iskMaps.corpId]);
  recipient = { at: Date.now(), name: names.get(config.iskMaps.corpId)?.name ?? null };
  return recipient.name;
}

// GET /api/ads — the adverts the banner cycles, how to buy one, and the
// caller's account's time without adverts (hidden: the banner stays away).
adsRouter.get('/', async (req, res) => {
  if (!adsOn()) { res.json({ enabled: false }); return; }
  try {
    const adFree = await adFreeFor(await resolveOwnerId(req));
    const hidden = !!adFree.until && new Date(adFree.until).getTime() > Date.now();
    res.json({
      enabled:     true,
      slotSeconds: SLOT_SECONDS,
      priceIsk:    config.ads.priceIsk,
      days:        config.ads.days,
      corpId:      config.iskMaps.corpId,
      corpName:    await recipientName(),
      ads:         hidden ? [] : await liveAds(),
      hidden,
      // How full the rotation is, so the advert window can say how often a
      // corp shows and when a new one would start.
      spots:       await adSpots(),
      adFree:      { ...adFree, priceIsk: config.ads.freePriceIsk, days: config.ads.freeDays },
    });
  } catch (err) {
    log.error('list failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// The caller's corp right now, from EVE (cached a few minutes per character).
// The session holds the corp from login, and on an open install nothing
// refreshes it, so a pilot who left a corp would otherwise still speak for it.
// A change is saved to the user and their live sessions, as the access sweep
// does. undefined: EVE couldn't say.
const CORP_TTL_MS = 5 * 60_000;
const corpSeen = new Map<number, { corpId: number | null; at: number }>();
async function currentCorp(req: Request): Promise<number | null | undefined> {
  const charId = Number(req.session.characterId);
  if (!Number.isInteger(charId) || charId <= 0) return undefined;
  const hit = corpSeen.get(charId);
  if (hit && Date.now() - hit.at < CORP_TTL_MS) return hit.corpId;
  const aff = (await fetchAffiliations([charId])).get(charId);
  if (!aff) return undefined;
  if (corpSeen.size > 5000) corpSeen.clear();
  corpSeen.set(charId, { corpId: aff.corpId, at: Date.now() });
  if (aff.corpId !== (req.session.userCorpId ?? null) && req.session.userId) {
    try {
      await db.query(`UPDATE users SET corp_id = $1, alliance_id = $2, updated_at = NOW() WHERE id = $3`,
        [aff.corpId, aff.allianceId, req.session.userId]);
      await refreshSessionAffiliation(req.session.userId, aff.corpId, aff.allianceId);
    } catch (err) { log.warn('corp refresh failed:', err); }
    req.session.userCorpId = aff.corpId ?? undefined;
    req.session.userAllianceId = aff.allianceId ?? undefined;
  }
  return aff.corpId;
}

/** For tests: forget the corps seen. */
export function forgetCorpsSeen(): void { corpSeen.clear(); }

// GET /api/ads/mine — the caller's corp (as EVE has it now) and its advert,
// if it has applied or paid.
adsRouter.get('/mine', async (req, res) => {
  if (!adsOn()) { res.json({ enabled: false }); return; }
  // Shown from the corp EVE says now; from login's if EVE can't be reached.
  const fresh = await currentCorp(req);
  const corpId = fresh === undefined ? req.session.userCorpId ?? null : fresh;
  if (!corpId) { res.json({ enabled: true, corpId: null, ad: null }); return; }
  try {
    const ad = (await allAds()).find((a) => a.corpId === corpId) ?? null;
    const corpName = ad?.name || (await resolveEntityNames([corpId])).get(corpId)?.name || null;
    res.json({
      enabled: true,
      corpId,
      corpName,
      corpTicker: ad?.ticker || null,
      maxTagline: TAGLINE_MAX,
      maxWebsite: WEBSITE_MAX,
      ad: ad && {
        until:          ad.until,
        tagline:        ad.tagline,
        website:        ad.website,
        pending:        ad.pending,
        pendingWebsite: ad.pendingWebsite,
        suspended:      ad.suspended,
        balance:        ad.balance,
        totalIsk:       ad.totalIsk,
        live:           ad.live,
        queued:         ad.queued,
        startsAt:       ad.startsAt,
      },
    });
  } catch (err) {
    log.error('mine failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// PUT /api/ads/mine { tagline, website } — apply for (or change) the caller's
// corp's advert. The corp is the one EVE says the pilot is in now, never one
// sent by the client. Any member may, before or after paying; the tagline and
// website wait for an admin, and the advert runs once paid and approved.
adsRouter.put('/mine', async (req, res) => {
  if (!adsOn()) { res.status(404).json({ error: 'not enabled' }); return; }
  const tagline = cleanTagline(req.body?.tagline ?? '');
  if (tagline == null) { res.status(400).json({ error: 'badTagline' }); return; }
  const website = cleanWebsite(req.body?.website);
  if (website == null) { res.status(400).json({ error: 'badWebsite' }); return; }
  if (!tagline && !website) { res.status(400).json({ error: 'empty' }); return; }
  // Only a pilot in the corp right now may speak for it: checked with EVE, and
  // refused if EVE can't say.
  const corpId = await currentCorp(req);
  if (corpId === undefined) { res.status(503).json({ error: 'Could not check your corporation with EVE. Try again in a minute.' }); return; }
  if (!corpId) { res.status(403).json({ error: 'No corporation' }); return; }
  try {
    await db.query(
      `INSERT INTO corp_ads (corp_id, tagline_pending, website_pending, tagline_pending_by, tagline_pending_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (corp_id) DO UPDATE
          SET tagline_pending = $2, website_pending = $3,
              tagline_pending_by = $4, tagline_pending_at = NOW()`,
      [corpId, tagline, website, req.session.characterId ?? null],
    );
    // Name and ticker for the admin list and the banner (ESI; a later poll
    // fills them in if it's down).
    await fillAdNames().catch(() => {});
    invalidateAdsCache();
    log.info(`advert application for corp ${corpId} by ${req.session.characterId}`);
    res.json({ ok: true, pending: tagline, pendingWebsite: website });
  } catch (err) {
    log.error('apply failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// PUT /api/ads/adfree { on } — what the caller's account's ISK donations buy
// from now on: time without adverts (on) or extra maps (off). Donations
// already received keep what they were for.
adsRouter.put('/adfree', async (req, res) => {
  if (!adsOn()) { res.status(404).json({ error: 'not enabled' }); return; }
  const on = req.body?.on;
  if (typeof on !== 'boolean') { res.status(400).json({ error: 'on must be true or false' }); return; }
  const ownerId = await resolveOwnerId(req);
  if (ownerId == null) { res.status(403).json({ error: 'No account' }); return; }
  try {
    await setDonateFor(ownerId, on);
    log.info(`account ${ownerId} donations now buy ${on ? 'ad-free time' : 'maps'}`);
    res.json({ ok: true, adFree: { ...(await adFreeFor(ownerId)), priceIsk: config.ads.freePriceIsk, days: config.ads.freeDays } });
  } catch (err) {
    log.error('adfree failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// DELETE /api/ads/mine/pending — withdraw an application still waiting.
adsRouter.delete('/mine/pending', async (req, res) => {
  if (!adsOn()) { res.status(404).json({ error: 'not enabled' }); return; }
  const corpId = await currentCorp(req);
  if (corpId === undefined) { res.status(503).json({ error: 'Could not check your corporation with EVE. Try again in a minute.' }); return; }
  if (!corpId) { res.status(403).json({ error: 'No corporation' }); return; }
  try {
    await db.query(
      `UPDATE corp_ads SET tagline_pending = NULL, website_pending = NULL,
              tagline_pending_by = NULL, tagline_pending_at = NULL WHERE corp_id = $1`, [corpId]);
    invalidateAdsCache();
    res.json({ ok: true });
  } catch (err) {
    log.error('withdraw failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});
