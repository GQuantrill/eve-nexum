import { Router } from 'express';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { createLogger } from '../utils/logger.js';
import { resolveEntityNames } from '../services/entityNames.js';
import { adsOn, allAds, cleanTagline, liveAds, TAGLINE_MAX } from '../services/corpAds.js';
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

// GET /api/ads — the adverts the banner cycles, and how to buy one.
adsRouter.get('/', async (_req, res) => {
  if (!adsOn()) { res.json({ enabled: false }); return; }
  try {
    res.json({
      enabled:     true,
      slotSeconds: SLOT_SECONDS,
      priceIsk:    config.ads.priceIsk,
      days:        config.ads.days,
      corpId:      config.iskMaps.corpId,
      corpName:    await recipientName(),
      ads:         await liveAds(),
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

// GET /api/ads/mine — the caller's corp's advert, if it has ever paid.
adsRouter.get('/mine', async (req, res) => {
  if (!adsOn()) { res.json({ enabled: false }); return; }
  // Shown from the corp EVE says now; from login's if EVE can't be reached.
  const fresh = await currentCorp(req);
  const corpId = fresh === undefined ? req.session.userCorpId ?? null : fresh;
  if (!corpId) { res.json({ enabled: true, corpId: null, ad: null }); return; }
  try {
    const ad = (await allAds()).find((a) => a.corpId === corpId) ?? null;
    res.json({
      enabled: true,
      corpId,
      maxTagline: TAGLINE_MAX,
      ad: ad && {
        until:     ad.until,
        tagline:   ad.tagline,
        pending:   ad.pending,
        suspended: ad.suspended,
        balance:   ad.balance,
      },
    });
  } catch (err) {
    log.error('mine failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// PUT /api/ads/mine/tagline { tagline } — suggest the corp's tagline. Any member
// of a corp that has paid may; it shows only once an admin approves it. An
// empty tagline withdraws a suggestion that is still waiting.
adsRouter.put('/mine/tagline', async (req, res) => {
  if (!adsOn()) { res.status(404).json({ error: 'not enabled' }); return; }
  const tagline = cleanTagline(req.body?.tagline);
  if (tagline == null) { res.status(400).json({ error: 'tagline must be text' }); return; }
  // Only a pilot in the corp right now may speak for it: checked with EVE, and
  // refused if EVE can't say.
  const corpId = await currentCorp(req);
  if (corpId === undefined) { res.status(503).json({ error: 'Could not check your corporation with EVE. Try again in a minute.' }); return; }
  if (!corpId) { res.status(403).json({ error: 'No corporation' }); return; }
  try {
    const { rowCount } = await db.query(
      `UPDATE corp_ads
          SET tagline_pending    = NULLIF($1, ''),
              tagline_pending_by = CASE WHEN $1 = '' THEN NULL ELSE $2::int END,
              tagline_pending_at = CASE WHEN $1 = '' THEN NULL ELSE NOW() END
        WHERE corp_id = $3`,
      [tagline, req.session.characterId ?? null, corpId],
    );
    if (!rowCount) { res.status(403).json({ error: 'Your corporation has no advert' }); return; }
    log.info(`tagline suggested for corp ${corpId} by ${req.session.characterId}`);
    res.json({ ok: true, pending: tagline || null });
  } catch (err) {
    log.error('tagline failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});
