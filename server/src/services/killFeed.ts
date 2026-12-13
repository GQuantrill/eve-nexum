import { config } from '../config.js';
import { db } from '../db.js';
import { createLogger } from '../utils/logger.js';
import { activeMapIds, publishToMap } from './mapEvents.js';
import { resolveEntityNames } from './entityNames.js';
import { notifyDiscord, killEmbed, specialKillEmbed } from './discord.js';
import { recordKill, recordLiveKill, type BufferedKill } from './killBuffer.js';
import { recordPvpKill, flushPvpKills } from './pvpHistory.js';
import { storeKill } from './killStore.js';
import { tagsFor, loadGroups, attackerTypeIds, specialKinds, type SpecialKind } from './killTags.js';
import { getSetting, setSetting } from './appSettings.js';

// A single decorated kill, shared by the live SSE `kill.recent` event and the
// REST backfill (routes/maps.ts). Every display name is resolved by US from a
// numeric id (resolveEntityNames + SDE) — no zKill-supplied string is ever
// forwarded (ESI killmails carry only ids anyway).
export interface KillRow {
  killmailId:          number;
  atMs:                number;
  eveSystemId:         number;
  systemName:          string;
  regionName:          string | null;
  shipTypeId:          number;
  shipTypeName:        string;
  totalValue:          number;
  victimCharacterId:   number | null;
  victimName:          string | null;
  victimCorporationId: number | null;
  victimCorpName:      string | null;
  npc:                 boolean;
  /** Why it's a special kill (capital, 1B+, dictor, smartbomb); empty if not. */
  special:             SpecialKind[];
  finalBlow: {
    characterId:   number | null;
    name:          string | null;
    corporationId: number | null;
    corpName:      string | null;
    shipTypeId:    number;
    shipName:      string;
  } | null;
}

// Static SDE lookups, cached in-process (system/region and ship-type names never
// change between SDE re-seeds). Shared by the live consumer and the backfill.
const systemMetaCache = new Map<number, { systemName: string; regionName: string | null }>();
export async function resolveSystemMeta(id: number): Promise<{ systemName: string; regionName: string | null }> {
  const hit = systemMetaCache.get(id);
  if (hit) return hit;
  const { rows } = await db.query<{ systemName: string; regionName: string | null }>(
    `SELECT s.name AS "systemName", r.name AS "regionName"
       FROM solar_systems s
       LEFT JOIN map_regions r ON r.id = s.region_id
      WHERE s.id = $1`,
    [id],
  );
  const meta = rows[0] ?? { systemName: String(id), regionName: null };
  systemMetaCache.set(id, meta);
  return meta;
}

const shipNameCache = new Map<number, string>();
export async function resolveShipTypeName(id: number): Promise<string> {
  if (!id) return '';
  const hit = shipNameCache.get(id);
  if (hit !== undefined) return hit;
  const { rows } = await db.query<{ name: string }>(`SELECT name FROM item_types WHERE id = $1`, [id]);
  const name = rows[0]?.name ?? '';
  shipNameCache.set(id, name);
  return name;
}

// Decorate a buffered kill into the full KillRow the client renders: who/what/
// where resolved by US from the numeric ids (resolveEntityNames + SDE) — no
// zKill-supplied string is ever forwarded. Used by both the live SSE path and
// the REST backfill (which reads the in-memory buffer).
export async function buildKillRow(k: BufferedKill): Promise<KillRow> {
  const [meta, shipTypeName, fbShipName, names] = await Promise.all([
    resolveSystemMeta(k.eveSystemId),
    resolveShipTypeName(k.shipTypeId),
    resolveShipTypeName(k.finalBlowShipTypeId),
    resolveEntityNames([
      k.victimCharacterId, k.victimCorporationId,
      k.finalBlowCharacterId, k.finalBlowCorporationId,
    ]),
  ]);
  const hasFinalBlow = k.finalBlowCharacterId != null || k.finalBlowCorporationId != null || k.finalBlowShipTypeId > 0;
  return {
    killmailId: k.killmailId, atMs: k.atMs, eveSystemId: k.eveSystemId,
    systemName: meta.systemName, regionName: meta.regionName,
    shipTypeId: k.shipTypeId, shipTypeName, totalValue: k.totalValue,
    victimCharacterId: k.victimCharacterId,
    victimName: k.victimCharacterId ? names.get(k.victimCharacterId)?.name ?? null : null,
    victimCorporationId: k.victimCorporationId,
    victimCorpName: k.victimCorporationId ? names.get(k.victimCorporationId)?.name ?? null : null,
    npc: k.npc,
    special: k.special ?? [],
    finalBlow: hasFinalBlow ? {
      characterId:   k.finalBlowCharacterId,
      name:          k.finalBlowCharacterId ? names.get(k.finalBlowCharacterId)?.name ?? null : null,
      corporationId: k.finalBlowCorporationId,
      corpName:      k.finalBlowCorporationId ? names.get(k.finalBlowCorporationId)?.name ?? null : null,
      shipTypeId:    k.finalBlowShipTypeId,
      shipName:      fbShipName,
    } : null,
  };
}

// Single-process consumer of zKillboard's live killmail feed. Filters to
// high-value kills in systems that are currently on a live map and pushes a
// `kill.recent` event over the SSE stream so the client can flash the system
// node. Opt-in (KILL_FEED=1).
//
// Transport is zKill's R2Z2 "ephemeral" feed (the replacement for the
// sunset-2026 RedisQ): fetch a starting sequence, then GET each
// /ephemeral/{seq}.json in order, incrementing until a 404 (caught up), then
// sleep >= 6s and resume. Fair-use: one consumer, a reachable User-Agent
// contact (a blank UA is Cloudflare-blocked), stay under 15 req/s, and honour
// the mandatory 6s idle wait (violating it earns a 403). When refused (429, or
// 403), back off for minutes and honour Retry-After: retrying every few
// seconds keeps the whole IP refused. See https://zkillboard.com/api/docs/
const log = createLogger('killFeed');

const R2Z2_SEQUENCE_URL = 'https://r2z2.zkillboard.com/ephemeral/sequence.json';
const r2z2KillUrl = (seq: number) => `https://r2z2.zkillboard.com/ephemeral/${seq}.json`;
const USER_AGENT = `Eve-Nexum/1.0 (${config.killFeed.contact})`; // non-blank UA required (Cloudflare)
const FETCH_TIMEOUT_MS = 15_000;
const MAX_BACKOFF_MS = 30_000;
// Refused by R2Z2 (429/403): wait at least this, doubling to the max, or as
// long as its Retry-After asks if that's longer -- plus 1-5 minutes at random,
// so instances refused together (one IP, one ban) don't all come back at once.
const REFUSED_MIN_MS = 2 * 60_000;
const REFUSED_MAX_MS = 30 * 60_000;
const IDLE_SLEEP_MS = 10_000; // wait after a 404 (caught up). R2Z2 mandates >=6s (shorter is 403'd); 10s is comfortably safe and kills already lag by minutes.
// At most ~1 req/s while catching up. R2Z2 caps at 15 req/s per IP, and
// several nexum instances can share one IP (three on the main host, all with
// the feed on, all restarted together on a deploy): at 5 each they sat right
// on the cap between them and got the IP refused (429) for hours, and at 2.5
// each, catching up on hours of kills, refused again. Kills arrive every ~5s
// on average, so this still keeps up easily.
const REQ_SPACING_MS = 1_000;
// After a restart or an outage, read back at most this far: the last 15
// minutes, not hours (an hours-long catch-up is thousands of requests per
// instance). Older kills could no longer flash anyway; the in-memory kill log
// and live heat refill as new kills come in, and the week-long store
// (killStore) keeps what it already had.
const CATCHUP_SECONDS = 15 * 60;
const SEEN_CAP = 2000;

// R2Z2 ephemeral payload — untrusted external input. Every field is coerced with
// Number() at the use site. ESI killmails carry only ids (no names); the display
// names we send to clients are resolved by US from those ids (resolveEntityNames
// + SDE), so no zKill-supplied string is ever forwarded.
interface EsiKillmail {
  killmail_id?:     number;
  killmail_time?:   string;
  solar_system_id?: number;
  victim?:          { ship_type_id?: number; character_id?: number; corporation_id?: number; alliance_id?: number };
  attackers?:       Array<{ character_id?: number; corporation_id?: number; alliance_id?: number; ship_type_id?: number; weapon_type_id?: number; final_blow?: boolean }>;
}
interface EphemeralKill {
  killmail_id?: number;
  esi?:         EsiKillmail;       // the raw ESI killmail (R2Z2 nests it under `esi`)
  zkb?:         { totalValue?: number; npc?: boolean; solo?: boolean; awox?: boolean; locationID?: number; labels?: unknown };
  uploaded_at?: number;            // unix seconds R2Z2 published it
}

// Bounded FIFO of recently-seen killmail ids — drops repeats across reconnects
// without growing unbounded (insertion order lets us evict the oldest).
const seen = new Set<number>();
function markSeen(id: number): boolean {
  if (seen.has(id)) return false;
  seen.add(id);
  if (seen.size > SEEN_CAP) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

// GET a JSON document. A 404 is a normal signal (no killmail at this sequence
// yet), returned as status 404 with a null body rather than thrown.
/** R2Z2 refused us (rate limited). `waitMs` is its Retry-After, if any. */
export class R2z2Refused extends Error {
  constructor(readonly status: number, readonly waitMs: number | null) {
    super(`R2Z2 HTTP ${status}`);
  }
}

/** A Retry-After header (seconds, or an HTTP date) in ms; null when absent or
 *  unreadable. Capped, so a bad header can't park the feed for days. */
export function retryAfterMs(h: string | null, now = Date.now()): number | null {
  if (!h) return null;
  const secs = Number(h);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(h) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 2 * 60 * 60_000) : null;
}

async function getJson(url: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: 'error',
  });
  if (res.status === 404) return { status: 404, body: null };
  if (res.status === 429 || res.status === 403) {
    throw new R2z2Refused(res.status, retryAfterMs(res.headers.get('retry-after')));
  }
  if (!res.ok) throw new Error(`R2Z2 HTTP ${res.status}`);
  return { status: 200, body: await res.json() };
}

// Process one ephemeral killmail: buffer it, then (if a map is watching its
// system) decorate + publish + Discord.
//
// `replayed` marks a killmail a previous run of this server already handled
// (the boot-time replay re-reads the last few hours to refill the in-memory
// buffers): it goes into the buffers and the live tally, but isn't counted into
// the PvP history again, and doesn't flash a node or post to Discord twice.
export async function processKill(body: EphemeralKill, replayed = false): Promise<void> {
  const km = body.esi ?? {};
  const killmailId    = Number(body.killmail_id ?? km.killmail_id);
  const solarSystemId = Number(km.solar_system_id);
  if (!Number.isFinite(killmailId) || !Number.isFinite(solarSystemId)) return;
  if (!markSeen(killmailId)) return;
  stats.seen++;

  // Tally EVERY kill (BEFORE the value filter below) into the per-system live
  // heat counter, cluster-wide. /activity/current-kills prefers this live count
  // over ESI's hourly snapshot per system (it overrides, never sums, so no
  // double counting), giving a near-real-time heatmap that also covers wormhole
  // space — which CCP's ESI system_kills aggregate omits. Bucketed to mirror
  // ESI: npc = killed by NPCs, else pod (capsule victim: 670 / Genolution 33328),
  // else ship.
  {
    const victimShip = Number(km.victim?.ship_type_id) || 0;
    const bucket = body.zkb?.npc ? 'npc' : (victimShip === 670 || victimShip === 33328 ? 'pod' : 'ship');
    const kmTime = km.killmail_time ? Date.parse(km.killmail_time) : NaN;
    const at = Number.isFinite(kmTime) ? kmTime : Date.now();
    recordLiveKill(solarSystemId, at, bucket);
    // Player kills only (pods included) for the PvP forecast.
    if (bucket !== 'npc' && !replayed) recordPvpKill(solarSystemId, at);
  }

  const totalValue = Number(body.zkb?.totalValue ?? 0);

  // Numeric ids only from the (untrusted) killmail. character_id is absent for
  // structure/NPC-only losses -> null. `Number(x) || null` maps 0/NaN to null;
  // a real id is a large positive number so it survives.
  const shipTypeId          = Number(km.victim?.ship_type_id) || 0;
  const victimCharacterId   = Number(km.victim?.character_id) || null;
  const victimCorporationId = Number(km.victim?.corporation_id) || null;
  const parsed = km.killmail_time ? Date.parse(km.killmail_time) : NaN;
  const atMs = Number.isFinite(parsed) ? parsed : Date.now();

  // Final-blow attacker (numeric ids only) so the killboard panel can render the
  // live kill as a full row; and zKill's npc flag so the panel's NPC toggle works.
  const fb = km.attackers?.find((a) => a?.final_blow);
  const finalBlowCharacterId   = Number(fb?.character_id) || null;
  const finalBlowCorporationId = Number(fb?.corporation_id) || null;
  const finalBlowShipTypeId    = Number(fb?.ship_type_id) || 0;
  const npc = !!body.zkb?.npc;

  // Record EVERY kill into the rolling buffer, whatever its value and whether or
  // not a map is open: the killboard pane shows the cheap ones too, so it can
  // run ahead of zKill's hour-cached REST list; the kill log applies the ISK
  // floor when it reads.
  const buffered: BufferedKill = {
    killmailId, atMs, eveSystemId: solarSystemId,
    shipTypeId, totalValue, victimCharacterId, victimCorporationId,
    victimAllianceId: Number(km.victim?.alliance_id) || null,
    finalBlowCharacterId, finalBlowCorporationId,
    finalBlowAllianceId: Number(fb?.alliance_id) || null,
    finalBlowShipTypeId,
    attackerCount: Array.isArray(km.attackers) ? km.attackers.length : 0,
    solo: !!body.zkb?.solo,
    npc,
  };
  const typeIds = attackerTypeIds(km.attackers);
  // The victim's hull too, to spot a capital.
  const groupOf = await loadGroups([...typeIds, shipTypeId]);
  buffered.tags = tagsFor(
    { locationId: Number(body.zkb?.locationID) || null, solo: buffered.solo, npc, awox: !!body.zkb?.awox, labels: body.zkb?.labels, typeIds },
    groupOf,
  );
  buffered.special = specialKinds(buffered, groupOf);
  recordKill(buffered);
  // The week-long store behind the killboard's windows and whole-map view; the
  // killmail id is its key, so a replayed kill is a no-op there.
  storeKill({ ...buffered, tags: buffered.tags });

  // A special kill goes out whatever its value: a dictor kill on a gate is
  // often cheap, and it's exactly what the special-kill alerts are for.
  const overMin = totalValue >= config.killFeed.minValueIsk;
  if (!overMin && !buffered.special.length) return;
  stats.overMin++;
  // Already flashed and posted by the run that first saw it.
  if (replayed) return;

  // A killmail arriving long after the kill (e.g. a feed catch-up replaying a
  // backlog) is history, not news: keep it in the buffer for the kill log, but
  // don't flash nodes or post to Discord as if it just happened.
  if (Date.now() - atMs > config.killFeed.maxLagSeconds * 1000) {
    stats.stale++;
    return;
  }

  // Two independent outputs:
  //  - SSE flash + log: only for maps a client is CURRENTLY watching (no point
  //    pushing to a disconnected browser).
  //  - Discord: fires SERVER-SIDE regardless of viewers — the whole point of the
  //    webhook is to reach people who don't have the map open.
  const live = activeMapIds();
  const anyHooks = await anyKillWebhooks();
  if (!live.length && !anyHooks) return; // nothing to do this kill

  // Watched maps containing this system (SSE targets).
  const liveMaps: string[] = live.length
    ? (await db.query<{ mapId: string }>(
        `SELECT DISTINCT map_id AS "mapId"
           FROM map_systems WHERE eve_system_id = $1 AND map_id = ANY($2::uuid[])`,
        [solarSystemId, live],
      )).rows.map((r) => r.mapId)
    : [];

  // Corp/alliance maps containing this system that have a kill or special-kill
  // webhook — viewers irrelevant. Deduped to distinct settings.
  const hooks = anyHooks
    ? (await db.query<KillHookRow>(
        `SELECT DISTINCT COALESCE(cds.kill_webhook, ads.kill_webhook)    AS "killWebhook",
                COALESCE(cds.kill_min_isk, ads.kill_min_isk, 0) AS "killMinIsk",
                COALESCE(cds.special_kill_webhook, ads.special_kill_webhook) AS "specialWebhook",
                COALESCE(cds.special_kill_kinds, ads.special_kill_kinds, '{}'::text[]) AS "specialKinds"
           FROM map_systems ms
           JOIN maps m ON m.id = ms.map_id
           LEFT JOIN corp_discord_settings     cds ON cds.corp_id     = m.corp_id
           LEFT JOIN alliance_discord_settings ads ON ads.alliance_id = m.alliance_id
          WHERE ms.eve_system_id = $1
            AND (COALESCE(cds.kill_webhook, ads.kill_webhook) IS NOT NULL
              OR COALESCE(cds.special_kill_webhook, ads.special_kill_webhook) IS NOT NULL)`,
        [solarSystemId],
      )).rows
    : [];

  if (!liveMaps.length && !hooks.length) return;

  const killRow = await buildKillRow(buffered);

  for (const mapId of liveMaps) {
    publishToMap(mapId, { type: 'kill.recent', actor: null, ...killRow });
  }
  if (liveMaps.length) {
    stats.forwarded++;
    log.info(`forwarded kill in ${killRow.systemName} (${Math.round(totalValue / 1e6)}M ISK) -> ${liveMaps.length} map(s)`);
  }

  dispatchDiscord(hooks, killRow, overMin);
}

interface KillHookRow {
  killWebhook: string | null; killMinIsk: string;
  specialWebhook: string | null; specialKinds: string[];
}

// Send Discord kill alerts for each matched corp/alliance map's settings:
//  - a special-kill alert when the kill is one of the kinds the org asked for,
//    whatever its value;
//  - otherwise the ordinary kill alert, when the kill clears both the feed's
//    floor and the org's own minimum.
// Special alerts go first so that, where both point at the same webhook, the
// channel gets the special one. Dedupes by URL so two maps sharing a webhook get
// a single message.
export function dispatchDiscord(hooks: KillHookRow[], kill: KillRow, overFeedMin: boolean): void {
  const sent = new Set<string>();
  for (const h of hooks) {
    if (!h.specialWebhook || sent.has(h.specialWebhook)) continue;
    const kinds = kill.special.filter((k) => h.specialKinds.includes(k));
    if (!kinds.length) continue;
    sent.add(h.specialWebhook);
    notifyDiscord(h.specialWebhook, specialKillEmbed(kill, kinds)); // SSRF-guarded + queued inside
  }
  if (overFeedMin) {
    for (const h of hooks) {
      if (!h.killWebhook || sent.has(h.killWebhook)) continue;
      if (kill.totalValue < Number(h.killMinIsk)) continue;
      sent.add(h.killWebhook);
      notifyDiscord(h.killWebhook, killEmbed(kill));
    }
  }
  if (sent.size) log.info(`kill Discord: dispatched to ${sent.size} webhook(s) for ${kill.systemName}`);
}

// Cheap cached "does any org have a kill webhook?" — so a deployment that doesn't
// use Discord kill alerts pays nothing per kill (no map lookup at all). Refreshed
// at most once a minute; a newly-added webhook takes effect within ~60s.
let hooksCheckedAt = 0;
let hooksPresent = false;
async function anyKillWebhooks(): Promise<boolean> {
  const now = Date.now();
  if (now - hooksCheckedAt < 60_000) return hooksPresent;
  try {
    const { rows } = await db.query<{ present: boolean }>(
      `SELECT (EXISTS(SELECT 1 FROM corp_discord_settings     WHERE kill_webhook IS NOT NULL OR special_kill_webhook IS NOT NULL)
            OR EXISTS(SELECT 1 FROM alliance_discord_settings WHERE kill_webhook IS NOT NULL OR special_kill_webhook IS NOT NULL)) AS present`,
    );
    hooksPresent = !!rows[0]?.present;
    hooksCheckedAt = now;
  } catch (err) {
    log.warn('kill Discord webhook check failed:', err instanceof Error ? err.message : err);
  }
  return hooksPresent;
}

let running = false;

// Rolling counters for the heartbeat log, so "is the feed actually working?" is
// observable: `seen` = killmails pulled from the firehose, `overMin` = those at
// or above the ISK floor, `stale` = of those, arrived too late to flash,
// `forwarded` = those in a currently-viewed map's systems (the ones that flash
// a node). seen climbing with forwarded stuck at 0
// just means no big kill has happened in a mapped system yet — not a fault.
const stats = { seen: 0, overMin: 0, stale: 0, forwarded: 0 };
const HEARTBEAT_MS = 120_000;

// Where the feed has got to, kept across restarts in app_settings. Every
// sequence at or below it has been fully handled (buffered, counted, flashed),
// so a restart resumes after it instead of jumping to the newest killmail and
// silently dropping whatever happened while the server was down.
const CURSOR_KEY = 'killfeed_sequence';
const CURSOR_SAVE_MS = 60_000;
// How far below the head the search for the catch-up window's start looks
// (15 minutes is ~200 killmails; this leaves plenty of room). Each search step
// is a request, so a narrower range is fewer of them.
const MAX_REPLAY = 3_000;

const feed = {
  seq:        null as number | null, // next sequence to fetch
  processed:  null as number | null, // last sequence fully handled
  replayUntil: -1,                   // sequences <= this were handled by an earlier run
  lastUploadedMs: 0,                 // when R2Z2 published the last killmail we handled
};

export interface StartPlan { start: number; replayUntil: number }

/**
 * Where to start reading after a boot: `windowStart`, the start of the short
 * catch-up window (CATCHUP_SECONDS back), and never further back -- whatever
 * happened while the server was down for longer than that is skipped, not
 * replayed. Everything up to the saved cursor is a replay (already counted
 * and flashed by an earlier run); with no cursor (first run) everything before
 * the current head is.
 */
export function planStart(head: number, windowStart: number, saved: number | null): StartPlan {
  const start = Math.max(Math.min(windowStart, head), 1);
  const replayUntil = saved != null && saved < head ? saved : head - 1;
  return { start, replayUntil };
}

/** The first sequence R2Z2 published at or after `targetMs`, by binary search
 *  on uploaded_at. Falls back to an estimate if R2Z2 misbehaves. */
async function sequenceAt(targetMs: number, head: number): Promise<number> {
  let lo = Math.max(1, head - MAX_REPLAY);
  let hi = head;
  try {
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      const { status, body } = await getJson(r2z2KillUrl(mid));
      await sleep(REQ_SPACING_MS);
      // A 404 below the head is a killmail R2Z2 no longer keeps: too old.
      const up = status === 200 ? Number((body as EphemeralKill).uploaded_at) * 1000 : -Infinity;
      if (up < targetMs) lo = mid; else hi = mid;
    }
    return hi;
  } catch (err) {
    // Refused: no point carrying on from an estimate; the loop backs off.
    if (err instanceof R2z2Refused) throw err;
    log.warn('R2Z2 backfill search failed, estimating:', err instanceof Error ? err.message : err);
    return Math.max(1, head - 200); // ~15 minutes of kills
  }
}

async function loadCursor(): Promise<number | null> {
  try {
    const v = Number(await getSetting(CURSOR_KEY));
    return Number.isInteger(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

// Save the cursor only after the PvP counts up to it are flushed, so a crash
// can lose a minute of counts but never count a killmail twice.
async function saveCursor(): Promise<void> {
  const upTo = feed.processed;
  if (upTo == null) return;
  await flushPvpKills();
  await setSetting(CURSOR_KEY, String(upTo), null);
}

async function boot(): Promise<number> {
  const { body } = await getJson(R2Z2_SEQUENCE_URL);
  const head = Number((body as { sequence?: number } | null)?.sequence);
  if (!Number.isFinite(head)) throw new Error('R2Z2 sequence.json: missing sequence');
  const saved = await loadCursor();
  const back = Math.min(config.killFeed.backfillSeconds, CATCHUP_SECONDS);
  const windowStart = await sequenceAt(Date.now() - back * 1000, head);
  const plan = planStart(head, windowStart, saved);
  feed.replayUntil = plan.replayUntil;
  log.info(`starting at sequence ${plan.start} (head ${head}, ${head - plan.start} to catch up` +
    `${saved != null ? `, resuming after ${saved}` : ', no saved position'})`);
  return plan.start;
}

/** How long to wait after R2Z2 refuses us for the `n`th time running (1-based). */
export function refusedWaitMs(n: number, retryAfter: number | null, rand = Math.random()): number {
  const ours = Math.min(REFUSED_MIN_MS * 2 ** Math.max(0, n - 1), REFUSED_MAX_MS);
  return Math.max(ours, retryAfter ?? 0) + 60_000 + Math.floor(rand * 4 * 60_000);
}

async function loop(): Promise<void> {
  let backoff = 1_000;
  let refused = 0;
  while (running) {
    try {
      // Work out a starting sequence once (and again after a hard error resets it).
      if (feed.seq === null) feed.seq = await boot();
      const seq = feed.seq;
      const { status, body } = await getJson(r2z2KillUrl(seq));
      if (status === 404) {
        // Caught up — no killmail at this sequence yet. Wait (>= the 6s R2Z2
        // minimum), then retry the SAME sequence.
        await sleep(IDLE_SLEEP_MS);
        backoff = 1_000;
        refused = 0;
        continue;
      }
      const kill = body as EphemeralKill;
      await processKill(kill, seq <= feed.replayUntil);
      feed.processed = seq;
      const up = Number(kill.uploaded_at) * 1000;
      if (Number.isFinite(up)) feed.lastUploadedMs = up;
      feed.seq = seq + 1;           // advance past the processed killmail
      backoff = 1_000;
      refused = 0;
      await sleep(REQ_SPACING_MS);  // pace catch-up bursts under the 15 req/s cap
    } catch (err) {
      if (err instanceof R2z2Refused) {
        const wait = refusedWaitMs(++refused, err.waitMs);
        log.warn(`R2Z2 refused us (HTTP ${err.status}${err.waitMs != null ? `, Retry-After ${Math.round(err.waitMs / 1000)}s` : ''}); waiting ${Math.round(wait / 60_000)} min`);
        await sleep(wait);
        continue;
      }
      log.warn(`R2Z2 poll failed (retry in ${Math.round(backoff / 1000)}s):`, err instanceof Error ? err.message : err);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    }
  }
}

// Start the live kill feed. No-op unless KILL_FEED is set. Follows the
// startXxx() + feature-flag-gate pattern of the other background services.
export function startKillFeed(): void {
  if (!config.killFeed.enabled) {
    log.info('live kill feed disabled (KILL_FEED unset)');
    return;
  }
  if (running) return;
  running = true;
  log.info(`live kill feed enabled (R2Z2 ephemeral, min ${config.killFeed.minValueIsk.toLocaleString()} ISK)`);
  const hb = setInterval(() => {
    // `watched` = maps with a live SSE client right now. If this is 0, no kill
    // can ever forward regardless of the feed — the browser's event stream isn't
    // registering (nothing to match against).
    const behind = feed.lastUploadedMs ? Math.round((Date.now() - feed.lastUploadedMs) / 1000) : null;
    log.info(`heartbeat: ${stats.seen} seen, ${stats.overMin} >= min ISK, ${stats.stale} too late to flash, ${stats.forwarded} forwarded; ${activeMapIds().length} map(s) watched now; at sequence ${feed.processed ?? '-'}${behind != null ? `, ${behind}s behind R2Z2` : ''}`);
  }, HEARTBEAT_MS);
  hb.unref?.();
  const cursor = setInterval(() => {
    saveCursor().catch((err) => log.warn('saving feed position failed:', err instanceof Error ? err.message : err));
  }, CURSOR_SAVE_MS);
  cursor.unref?.();
  void loop();
}
