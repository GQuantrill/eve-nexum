import { Router } from 'express';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { createLogger } from '../utils/logger.js';
import { resolveEntityNames } from '../services/entityNames.js';
import { adsOn, allAds, cleanTagline, liveAds, TAGLINE_MAX } from '../services/corpAds.js';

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

// GET /api/ads/mine — the caller's corp's advert, if it has ever paid.
adsRouter.get('/mine', async (req, res) => {
  if (!adsOn()) { res.json({ enabled: false }); return; }
  const corpId = req.session.userCorpId ?? null;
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
  const corpId = req.session.userCorpId ?? null;
  const tagline = cleanTagline(req.body?.tagline);
  if (tagline == null) { res.status(400).json({ error: 'tagline must be text' }); return; }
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
