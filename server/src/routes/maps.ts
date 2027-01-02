import { sanitizeRollPlan } from '../services/rollPlan.js';
import { adsOn, adFreeFor } from '../services/corpAds.js';
import express, { Router } from 'express';
import { esiFetch } from '../utils/esi.js';
import { getScoutConnections } from './scout.js';

// How long a hole must have been missing from the eve-scout feed before the
// copy button's cleanup will remove the rows it wrote for it. The feed lists a
// hole until somebody reports it collapsed, so absence is usually real -- but a
// single stale or partial read would otherwise delete live holes out of a
// chain, and carrying a dead hole for an hour is much cheaper than that.
const SCOUT_GRACE_MINUTES = 60;
import type { Request, Response } from 'express';
import { db } from '../db.js';
import type { PoolClient } from 'pg';
import { requireAuth } from '../middleware/requireAuth.js';
import { authUser, isAdmin, isAllianceAdmin, canEditTopology, type Role } from '../middleware/authContext.js';
import { config } from '../config.js';
import { standingPermitsTarget, requiresPositiveStanding } from '../services/accessGrants.js';
import { getValidToken } from '../utils/eveToken.js';
import { SCOPE } from '../utils/esiScopes.js';
import { createLogger } from '../utils/logger.js';
import { resolveOwnerId } from '../utils/owner.js';
import { mapCapFor, countPersonalMaps, mapAllowanceFor } from '../services/mapAllowance.js';
import { parseMapBackup, restoreMapBackup, buildMapBackup, BackupError, MAX_BACKUP_SYSTEMS, insertBatch as insertBackupBatch, BACKUP_INCLUDE_ALL } from '../services/mapBackup.js';
import { MAX_NOTES_PER_MAP } from '../services/mapNotes.js';
import { selectClip, pasteIntoMap, MAX_PASTE_CHAINS } from '../services/mapPaste.js';
import { SIG_MAX_AGE_DAYS_MAX } from '../services/sigAgeSweep.js';
import { MAX_UNTANGLE_SYSTEMS } from '../services/untangleLayout.js';
import { runLayout, LayoutTimeoutError, LayoutBusyError } from '../services/layoutRunner.js';
import {
  assignChainNumber, reserveChainNumbers, clearChainReservation, setReservedNumber, dropStaleReservations, dropOrphanedChainNumbers,
  chainLabelCheck, moveChainNumbers, clearReservationsFor, clearChainNumbers, restoreChainNumbers, clearedChainCounts,
  CHAIN_LABEL_RE, MAX_CHAIN_LABEL_LEN,
} from '../services/chainNumber.js';
import { resolveEntityNames } from '../services/entityNames.js';
import { audit } from '../services/audit.js';
import { publishToMap } from '../services/mapEvents.js';
import { registerMapNotes } from './mapNotes.js';
import { registerMapReplay } from './mapReplay.js';
import { streamMapEvents } from '../services/mapStream.js';
import { trashSystem, trashConnection, restoreSystem, restoreConnection, type FarSig } from '../services/mapTrash.js';
import { listVisibleMaps, loadFullMap, loadSystemSignatures, loadSystemAnomalies, loadSystemStructures, CONNECTION_COLS } from '../services/mapRead.js';
import {
  connectionTypeError, connectionEndpointEveIds, systemEveIds, isProtectedGate, PROTECTED_GATE_ERROR,
} from '../services/connectionRules.js';
import { sdeSystemFacts } from '../services/sdeFacts.js';
import { contributorIsAtSystem, contributorMayLinkSystems } from '../services/contributorMovement.js';
import { readEsiShip } from './character.js';
import { listConnectionJumps, recordConnectionJump, setConnectionJumpHot, clearConnectionJumps } from '../services/connectionJumps.js';
import {
  createSignature, updateSignature, deleteSignature, DuplicateSignatureError, removeUnscannedOnSyncedMaps,
  createAnomaly, updateAnomaly, deleteAnomaly,
  createStructure, updateStructure, deleteStructure,
} from '../services/mapWrite.js';
import { reportPresence, removePresence } from '../services/presence.js';
import { copyMap } from '../services/mapCopy.js';
import { parseOrgTheme, type OrgThemeSeeds } from '../services/orgTheme.js';
import { notifyDiscord, k162Embed, connectionEmbed, chainEmbed, kspaceExitEmbed, eolEmbed, theraEmbed } from '../services/discord.js';
import { shortestRoutes } from '../services/routeGraph.js';
import { whSizeForCode } from './wormholes.js';
import { effectiveExpiryMs, lifeBucket, MAX_WH_LIFETIME_HOURS, UNTYPED_SEVER_HOURS } from '../data/whLifetimes.js';
import { buildKillRow } from '../services/killFeed.js';
import { recentKillsForSystems } from '../services/killBuffer.js';
import { storedKills, windowSeconds } from './killboard.js';
import { twNotesBySystem } from '../utils/tripwireNotes.js';
import { recordMapAudit, auditActor, systemLabel, inSystemLabel, connectionLabel, chainLabel, MAP_AUDIT_RETENTION_DAYS } from '../services/mapAudit.js';
import { W_MASS, W_SIZE, wandererSystemId, wandererLife, wandererSig, type WSystem, type WConn, type WSig } from '../services/wandererImport';

const log = createLogger('maps');
const discordLog = createLogger('discord');

// EVE system name → numeric ID lookup against the SDE-seeded solar_systems
// table. Used to backfill eve_system_id at write time when the client posts
// a system with only a name (e.g. wormhole picker / sig-paste paths that
// recognise the name but never resolved the ID). Returns null for unknown
// names, the existing ID if the caller already passed one in, or null on
// empty input. Idempotent and cheap — a single indexed equality lookup.
async function resolveEveSystemId(
  given: number | null | undefined,
  name: string | null | undefined,
): Promise<number | null> {
  if (typeof given === 'number' && Number.isFinite(given)) return given;
  if (!name) return null;
  const { rows } = await db.query<{ id: number }>(
    `SELECT id FROM solar_systems WHERE name = $1`,
    [name],
  );
  return rows[0]?.id ?? null;
}

// Best-effort ESI lookup of a player structure's owner corp ID. Requires
// the user's `esi-universe.read_structures.v1` scope and access to the
// structure itself (member of the owning corp or its alliance, or it
// being a public structure). 403/404 just means "we can't resolve it",
// not an error.
export async function resolveStructureOwnerCorp(
  userId: number,
  eveStructureId: number,
): Promise<number | null> {
  try {
    // getValidToken rather than the stored token: that one may have expired.
    // A character without the scope gets null without an ESI call.
    let token: string;
    try { token = await getValidToken(userId, [SCOPE.universeStructures]); }
    catch { return null; }
    const r = await esiFetch(`https://esi.evetech.net/v2/universe/structures/${eveStructureId}/`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) {
      if (r.status !== 403 && r.status !== 404) {
        log.warn(`ESI structure ${eveStructureId} returned ${r.status}`);
      }
      return null;
    }
    const data = await r.json() as { owner_id?: number };
    return data.owner_id ?? null;
  } catch (err) {
    log.error('resolveStructureOwnerCorp failed:', err);
    return null;
  }
}

export const mapsRouter = Router();
mapsRouter.use(requireAuth);

// ── Access control helpers ────────────────────────────────────────────────────

// How the current user can see this map. Determines which writes are allowed:
//   - owner          : their personal map (or a corp map they happened to create)
//   - corp_member    : visible via corp membership; role-gated for writes
//   - alliance_member: visible via alliance membership; role-gated for writes,
//                      lifecycle/management is alliance_admin-only
//   - shared         : explicit map_shares grant (character or corp) — full edit,
//                      no role check, but lock + owner-only ops still apply
export type AccessKind = 'owner' | 'corp_member' | 'alliance_member' | 'shared';
export interface MapMeta {
  userId:     number;
  corpId:     number | null;
  allianceId: number | null;
  locked:     boolean;
  accessKind: AccessKind;
  // Only meaningful when accessKind === 'shared': did the grant confer edit
  // rights (true) or view-only (false)? Undefined for owner/corp/alliance access.
  shareCanWrite?: boolean;
}

// UUID-shape guard. The maps router takes :mapId straight from the URL,
// and Postgres' uuid type throws a 22P02 on malformed input — which would
// crash the whole process as an unhandled async rejection. Cheap regex
// up front keeps that case as a clean 404.
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export async function getMapAccess(mapId: string, req: Request): Promise<MapMeta | null> {
  if (!UUID_RE.test(mapId)) return null;
  // Resolve identity from EITHER the session or an API-key context (req.apiAuth),
  // so the same access logic serves cookie clients and external API keys.
  const auth           = authUser(req);
  const userId         = auth.userId;
  const userCorpId     = auth.corpId;
  const userAllianceId = auth.allianceId;

  // Pull map + caller's EVE character id in one round-trip; the latter is
  // needed to match against map_shares.target_character_id.
  const { rows } = await db.query<{
    userId:     number;
    corpId:     number | null;
    allianceId: number | null;
    locked:     boolean;
    callerChar: number;
    mapOwner:    number | null;
    callerOwner: number | null;
  }>(
    `SELECT m.user_id AS "userId",
            m.corp_id AS "corpId",
            m.alliance_id AS "allianceId",
            m.locked,
            m.owner_id AS "mapOwner",
            u.character_id AS "callerChar",
            u.owner_id AS "callerOwner"
       FROM maps m
       JOIN users u ON u.id = $2
      WHERE m.id = $1`,
    [mapId, userId],
  );
  if (!rows.length) return null;
  const m = rows[0];
  const meta = (accessKind: AccessKind): MapMeta =>
    ({ userId: m.userId, corpId: m.corpId, allianceId: m.allianceId, locked: m.locked, accessKind });

  // Owner = this account. A map belongs to the account that owns it (any of
  // the account's characters), with a defensive fall back to the creating
  // character so you can never lose access to a map you made even if owner_id
  // is somehow unset.
  if (m.userId === userId || (m.mapOwner != null && m.callerOwner != null && m.mapOwner === m.callerOwner)) {
    return meta('owner');
  }

  // Corp map access. Two ways in:
  //   • Explicit corp deployment (CORP_ID): the map's corp must be listed;
  //     CORP_MAP_SHARED decides whether other listed corps see it.
  //   • Alliance deployment: any corp inside the (login-gated) alliance keeps
  //     its own corp map, visible to same-corp members — no CORP_ID list, since
  //     enumerating every member corp is unmanageable for a large alliance.
  const isCorpMap = m.corpId !== null && (
    (config.corpMode && config.corpIds.includes(m.corpId) && (config.corpMapShared || m.corpId === userCorpId))
    || (config.allianceMode && m.corpId === userCorpId)
  );
  if (isCorpMap) {
    return meta('corp_member');
  }

  // Alliance map: visible to members of the owning alliance (or every listed
  // alliance under ALLIANCE_MAP_SHARED). Mirrors the corp branch one scope up.
  const isAllianceMap = config.allianceMode
    && m.allianceId !== null
    && config.allianceIds.includes(m.allianceId)
    && (config.allianceMapShared || m.allianceId === userAllianceId);
  if (isAllianceMap) {
    return meta('alliance_member');
  }

  // Shared with this character / their corp / their alliance via an explicit
  // grant. Applies to ANY map scope: owner and corp/alliance members already
  // matched above, so this branch only ever admits a NON-member whom the owner
  // (or a corp/alliance admin) deliberately invited. The grant's can_write
  // decides view-only vs edit; if several grants match the same caller, the
  // most permissive wins. Corp/alliance grants resolve against the caller's
  // *current* ids, so switching corp/alliance moves access with them.
  const share = await db.query<{ canWrite: boolean }>(
    `SELECT can_write AS "canWrite" FROM map_shares
       WHERE map_id = $1
         AND ( target_character_id = $2
            OR ($3::int IS NOT NULL AND target_corp_id = $3)
            OR ($4::int IS NOT NULL AND target_alliance_id = $4) )
       ORDER BY can_write DESC
       LIMIT 1`,
    [mapId, m.callerChar, userCorpId, userAllianceId],
  );
  if (share.rowCount && share.rowCount > 0) {
    return { userId: m.userId, corpId: m.corpId, allianceId: m.allianceId,
             locked: m.locked, accessKind: 'shared', shareCanWrite: share.rows[0].canWrite };
  }

  return null;
}

// Strict owner gate. Used for the handful of operations that cross the
// "this is yours" line — rename, delete, lock, manage grants, generate
// public share links. Shared recipients explicitly cannot do these.
async function requireMapOwner(res: Response, mapId: string, req: Request): Promise<MapMeta | null> {
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return null; }
  if (access.accessKind !== 'owner') {
    res.status(403).json({ error: 'Only the owner can perform this action' });
    return null;
  }
  return access;
}

// Two tiers of write permission:
//
//   - requireMapContentWrite enforces *only* the role check. Used for routes
//     that mutate per-system content (signatures, structures, notes). An
//     admin-applied map lock freezes topology but leaves these open so the
//     map can still be used operationally while the layout is frozen.
//
//   - requireMapWrite is the strict version — role check plus lock check.
//     Used for everything that changes the map's *shape*: adding/removing
//     systems, moving systems, connections, map rename.
//
// Both helpers send the appropriate 403/404 and return null on failure.
export async function requireMapContentWrite(res: Response, mapId: string, req: Request): Promise<MapMeta | null> {
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return null; }

  const acting = authUser(req);
  // API-key writes need the 'write' scope; a 'read'/'events' key is refused
  // here regardless of the bound character's role. A 'write' key then still
  // passes through the same role check below (it acts as its bound character).
  if (acting.apiScope && acting.apiScope !== 'write') {
    res.status(403).json({ error: "This API key cannot write (needs the 'write' scope)" }); return null;
  }

  const role = acting.role;

  // The map's OWNER always writes it. Every other way in — corp member,
  // alliance member, OR an explicit share grant — remains bound by the caller's
  // own deployment role: a 'readonly' identity can view but never write, even to
  // a map shared with edit. A share only opens the DOOR to a map; normal roles
  // still govern what you can do once inside (solo installs make everyone
  // 'admin', so this only constrains restricted corp/alliance deployments).
  if (access.accessKind !== 'owner' && role === 'readonly') {
    res.status(403).json({ error: 'Write access required' }); return null;
  }
  // A view-only share grant (can_write = false) is a further, role-independent
  // ceiling: even an edit/full/admin recipient can only READ a map shared with
  // them view-only.
  if (access.accessKind === 'shared' && access.shareCanWrite === false) {
    res.status(403).json({ error: 'This map was shared with you view-only' }); return null;
  }
  return access;
}

// `movementExempt` is for the two routes a 'contributor' may reach — creating
// the system they just jumped into and the connection that jump implies. They
// still have to PROVE it (contributorIsAtSystem / contributorMayLinkSystems in
// the handlers); this flag only stops the blanket role refusal below from
// rejecting them before that check can run.
async function requireMapWrite(
  res: Response, mapId: string, req: Request, movementExempt = false,
): Promise<MapMeta | null> {
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return null;

  // A map's shape isn't a contributor's to change: no manual system add, no
  // moving or deleting systems, no connections, no rename. Content — signatures,
  // anomalies, structures, notes — went through requireMapContentWrite above and
  // stays open to them. The map's own owner is exempt: it's their map.
  if (!movementExempt && access.accessKind !== 'owner' && !canEditTopology(authUser(req).role)) {
    res.status(403).json({
      error: 'topology_forbidden',
      message: 'Your role can edit signatures, anomalies and structures, but not the map layout.',
    });
    return null;
  }

  // Topology (systems/connections/rename) is human-only — even a 'write' key,
  // which clears requireMapContentWrite above, can't reshape the map.
  if (authUser(req).apiScope) {
    res.status(403).json({ error: 'API keys cannot modify map topology' }); return null;
  }
  // Lock bypass mirrors who may toggle the lock: alliance maps need an alliance
  // admin, corp/personal maps an ordinary admin — so a corp admin can't edit
  // through an alliance lock they aren't allowed to set.
  const bypassRole = authUser(req).role;
  const canBypassLock = access.allianceId !== null ? isAllianceAdmin(bypassRole) : isAdmin(bypassRole);
  if (access.locked && !canBypassLock) {
    res.status(403).json({ error: 'Map is locked' }); return null;
  }
  return access;
}

// ── Discord intel webhooks ────────────────────────────────────────────────────
// Best-effort, corp-maps-only notifications. These resolve the human-readable
// names off the request path and enqueue; they never block the handler or throw
// (a webhook failure must not affect the user's action). Hooked into the
// interactive handlers — never the bulk seed/merge paths — so a region seed
// can't flood the channel. See discord_webhooks_feature.md.
//
// Per-corp region + per-map filtering (see discord_filters_feature.md) is
// applied at send time: a notification goes out only if the map isn't excluded
// AND the corp accepts the event's region. `regionAllowed` is the region half —
// pass on `all_regions`, or if any of the event's system regions is allowlisted.
function regionAllowed(allRegions: boolean, allow: string[], names: (string | null)[]): boolean {
  if (allRegions) return true;
  return names.some((n) => n != null && allow.includes(n));
}

// K162 notifications are deferred briefly so a follow-up edit — most usefully
// the wormhole's "leads to" — can be picked up and included. The send is keyed
// by signature id; at fire time we re-read the signature and send whatever it
// is *then* (skipping it if it's no longer a K162). A fixed cap means we never
// wait longer than this, and a second detection for an already-pending sig is
// ignored so the original deadline stands.
const K162_DEFER_MS = 10_000;
interface PendingK162 { timer: ReturnType<typeof setTimeout>; actor: string | null; }
const pendingK162 = new Map<string, PendingK162>();

// True when a map has an owning org that could have webhooks (corp or alliance).
// Personal maps never notify, so we skip them without a DB round-trip.
function hasOrg(meta: MapMeta): boolean { return meta.corpId != null || meta.allianceId != null; }

/** True when this signature write came from the Thera/Turnur copy button,
 *  identified by the provenance id that button stamps on every row it writes. */
function fromScoutFeed(scoutConnectionId: unknown): boolean {
  return typeof scoutConnectionId === 'string' && scoutConnectionId.length > 0;
}

export function dispatchK162(meta: MapMeta, sigId: string, systemId: string, actor: string | null): void {
  if (!hasOrg(meta)) {
    discordLog.info(`K162 detected (system ${systemId}) but not sending — personal map (no corp/alliance)`);
    return;
  }
  if (pendingK162.has(sigId)) {
    discordLog.info(`K162 (sig ${sigId}) already pending — keeping the existing ${K162_DEFER_MS / 1000}s window`);
    return;
  }
  discordLog.info(`K162 on org map (corpId=${meta.corpId ?? 'null'}/allianceId=${meta.allianceId ?? 'null'}, sig ${sigId}) — deferring ${K162_DEFER_MS / 1000}s to catch a leads-to`);
  const timer = setTimeout(() => {
    pendingK162.delete(sigId);
    void fireK162(sigId, actor);
  }, K162_DEFER_MS);
  pendingK162.set(sigId, { timer, actor });
}

// Send a pending K162 immediately — e.g. once its leads-to has been filled in —
// instead of waiting out the rest of the defer window. No-op if nothing is
// pending for this signature. Fires with the original detection's context.
export function flushK162(sigId: string): void {
  const p = pendingK162.get(sigId);
  if (!p) return;
  clearTimeout(p.timer);
  pendingK162.delete(sigId);
  discordLog.info(`K162 (sig ${sigId}) leads-to set — sending now instead of waiting`);
  void fireK162(sigId, p.actor);
}

// The Discord settings resolved for a map's org (corp OR alliance), read by LEFT
// JOINing both settings tables on the map's own corp_id / alliance_id — a map
// matches exactly one, so COALESCE picks that row (or the permissive defaults
// when the org has never saved settings). Includes the per-event webhook URLs.
const DISCORD_SETTINGS_JOIN = `
  LEFT JOIN corp_discord_settings     cds ON cds.corp_id     = m.corp_id
  LEFT JOIN alliance_discord_settings ads ON ads.alliance_id = m.alliance_id`;
const DISCORD_SETTINGS_COLS = `
  COALESCE(cds.all_regions,   ads.all_regions,   TRUE)          AS "allRegions",
  COALESCE(cds.regions,       ads.regions,       '{}'::text[])  AS "regions",
  COALESCE(cds.notify_chains, ads.notify_chains, TRUE)          AS "notifyChains",
  COALESCE(cds.notify_k162,   ads.notify_k162,   FALSE)         AS "notifyK162",
  COALESCE(cds.notify_exits,  ads.notify_exits,  FALSE)         AS "notifyExits",
  COALESCE(cds.notify_eol,    ads.notify_eol,    FALSE)         AS "notifyEol",
  COALESCE(cds.notify_thera,  ads.notify_thera,  FALSE)         AS "notifyThera",
  COALESCE(cds.connections_webhook, ads.connections_webhook)    AS "connectionsWebhook",
  COALESCE(cds.chains_webhook,      ads.chains_webhook)         AS "chainsWebhook",
  COALESCE(cds.exits_min_security,  ads.exits_min_security, 0.45) AS "exitsMinSecurity"`;

// leads-to tokens that are a class/band/unknown rather than a pinned system —
// mirrors the client's CLASS_OR_UNKNOWN set. A leads-to NOT in here is a
// specific connected system, i.e. the hole is resolved to a real destination.
const LEADS_TO_NON_SYSTEM = new Set([
  '', 'UNKNOWN',
  'C1-C3', 'C4-C5', 'C6', 'C13', 'THERA', 'POCHVEN', 'DRIFTER',
  'HS', 'LS', 'NS',
  'C1', 'C2', 'C3', 'C4', 'C5',
]);
// True once a hole's leads-to names a specific destination system (not empty,
// "unknown", or a class/band). Discord notifications fire only then — an
// unknown/class-only hole is surfaced on the map instead, not broadcast.
function leadsToIsSystem(leadsTo: string | null): boolean {
  return !LEADS_TO_NON_SYSTEM.has((leadsTo ?? '').trim().toUpperCase());
}

// Re-read the signature now (after the defer window) and send if it's still a
// K162, including the leads-to if one was set in the meantime.
async function fireK162(sigId: string, actor: string | null): Promise<void> {
  try {
    const { rows } = await db.query<{
      whType: string | null; leadsTo: string | null; system: string; systemClass: string;
      region: string | null; mapName: string; mapEnabled: boolean; allRegions: boolean; regions: string[];
      connectionsWebhook: string | null; connectedToDest: boolean; notifyK162: boolean;
    }>(
      // `connectedToDest`: a wormhole connection already links this K162's system
      // to the system its leads-to names — i.e. the far side of a hole we've
      // already mapped (and broadcast) from the other end. When true we skip the
      // K162 ping so the same hole isn't announced twice.
      `SELECT sg.wh_type AS "whType", sg.wh_leads_to AS "leadsTo",
              s.name AS "system", s.system_class AS "systemClass", s.region_name AS "region",
              m.name AS "mapName", m.discord_notify AS "mapEnabled",
              ${DISCORD_SETTINGS_COLS},
              EXISTS (
                SELECT 1 FROM map_connections c
                  JOIN map_systems os
                    ON os.id = (CASE WHEN c.source_id = s.id THEN c.target_id ELSE c.source_id END)
                 WHERE c.map_id = m.id
                   AND c.connection_type = 'standard'
                   AND (c.source_id = s.id OR c.target_id = s.id)
                   AND UPPER(os.name) = UPPER(sg.wh_leads_to)
              ) AS "connectedToDest"
         FROM map_signatures sg
         JOIN map_systems s ON s.id = sg.system_id
         JOIN maps m ON m.id = s.map_id
         ${DISCORD_SETTINGS_JOIN}
        WHERE sg.id = $1`,
      [sigId],
    );
    const r = rows[0];
    if (!r) { discordLog.info(`K162 (sig ${sigId}) removed before send — skipping`); return; }
    if (!r.connectionsWebhook) { discordLog.info(`K162 (sig ${sigId}) suppressed — no connections webhook configured`); return; }
    if (!r.notifyK162) { discordLog.info(`K162 (sig ${sigId}) suppressed — K162 pings off for this org`); return; }
    if ((r.whType ?? '').toUpperCase() !== 'K162') {
      discordLog.info(`K162 (sig ${sigId}) changed to "${r.whType ?? ''}" before send — skipping`);
      return;
    }
    if (!r.mapEnabled) {
      discordLog.info(`K162 (sig ${sigId}) suppressed — map "${r.mapName}" is excluded from Discord`);
      return;
    }
    if (!regionAllowed(r.allRegions, r.regions, [r.region])) {
      discordLog.info(`K162 (sig ${sigId}) suppressed — region "${r.region ?? 'unknown'}" not in the org filter`);
      return;
    }
    if (!leadsToIsSystem(r.leadsTo)) {
      discordLog.info(`K162 (sig ${sigId}) suppressed — leads-to "${r.leadsTo ?? 'unknown'}" is not a specific destination system`);
      return;
    }
    if (r.connectedToDest) {
      discordLog.info(`K162 (sig ${sigId}) suppressed — "${r.system}" is already connected to "${r.leadsTo}"; that hole was broadcast from the other end`);
      return;
    }
    notifyDiscord(r.connectionsWebhook, k162Embed({ system: r.system, systemClass: r.systemClass, leadsTo: r.leadsTo, mapName: r.mapName, actor }));
  } catch (e) {
    discordLog.warn(`K162 deferred dispatch failed: ${(e as Error).message}`);
  }
}

// The leads-to "band" a wormhole signature uses for an arrival class — mirrors
// whJumpConfirm.bandFor on the client so the server's wormhole-evidence check
// stays in step with what the client would treat as a plausible hole.
function whBand(cls: string): string {
  if (cls === 'C1' || cls === 'C2' || cls === 'C3') return 'C1-C3';
  if (cls === 'C4' || cls === 'C5') return 'C4-C5';
  return cls; // C6 / C13 / Thera / Pochven / Drifter / HS / LS / NS
}

// The wh_leads_to values a hole in `fromClass`-space could carry and still be a
// plausible candidate for a jump that ARRIVED in a `toClass`/`toName` system:
// unscanned ('' / 'unknown'), pinned to that exact system, or class/band-matched.
// (A hole pinned to a different system name is excluded — it's already solved.)
function candidateLeadsTo(toName: string, toClass: string): string[] {
  return ['', 'unknown', toName, whBand(toClass), toClass];
}

// Pochven's systems are filed by security (NS), but a hole into them reads
// "Pochven": match an arrival there as Pochven (web utils/whDest arrivalClass).
function arrivalClass(cls: string | null, region: string | null): string {
  return region === 'Pochven' ? 'Pochven' : (cls ?? '');
}

// Whether a jump between two systems looks like a real WORMHOLE jump rather than
// a gate / Ansiblex / bridge: at least one endpoint must hold a scanned wormhole
// signature that plausibly accounts for the hop. In-game gates are already typed
// 'gate' and never reach here; this catches jump-bridge hops between k-space
// systems that the stargate check can't (they aren't stargate-adjacent), which
// otherwise looked like fresh wormholes.
//
// Returns { backed, whType }: backed=false → suppress (no wormhole evidence);
// whType is the backing hole's type code for the embed + type filter, preferring
// the source-side sig's real code (e.g. 'C247') over a bare 'K162' twin, '' when
// unknown. Best-effort: on a query error we assume it IS a wormhole (fail-open,
// unknown type) rather than silently dropping a real one.
async function wormholeEvidence(
  sourceId: string, targetId: string,
  aName: string, aClass: string, bName: string, bClass: string,
): Promise<{ backed: boolean; whType: string }> {
  try {
    const { rows } = await db.query<{ whType: string | null }>(
      `SELECT sg.wh_type AS "whType"
         FROM map_signatures sg
        WHERE sg.sig_type = 'wormhole'
          AND ( (sg.system_id = $1 AND sg.wh_leads_to = ANY($3::text[]))
             OR (sg.system_id = $2 AND sg.wh_leads_to = ANY($4::text[])) )
        ORDER BY CASE WHEN COALESCE(sg.wh_type, '') NOT IN ('', 'K162') THEN 0 ELSE 1 END
        LIMIT 1`,
      [sourceId, targetId, candidateLeadsTo(bName, bClass), candidateLeadsTo(aName, aClass)],
    );
    if (rows.length === 0) return { backed: false, whType: '' };
    return { backed: true, whType: (rows[0].whType ?? '').toUpperCase() };
  } catch (e) {
    discordLog.warn(`wormhole-evidence check failed (assuming wormhole): ${(e as Error).message}`);
    return { backed: true, whType: '' };
  }
}

// Wormhole notification filters (type code / dest class / size). An empty list
// means "all" (the default). Type is fail-open on an unknown/empty code so a
// hole whose type isn't scanned yet is never silently dropped by a type filter;
// class and size are always known, so they match strictly.
function whListAllows(list: string[], value: string): boolean {
  return list.length === 0 || list.includes(value);
}
function whTypeAllows(list: string[], code: string): boolean {
  return list.length === 0 || code === '' || list.includes(code);
}

// Trade hubs (eve solar-system ids) used to size up a freshly revealed k-space
// exit: the nearest one by stargate jumps is reported in the rich exit embed.
const TRADE_HUBS: { id: number; name: string }[] = [
  { id: 30000142, name: 'Jita' },
  { id: 30002187, name: 'Amarr' },
  { id: 30002510, name: 'Rens' },
  { id: 30002659, name: 'Dodixie' },
  { id: 30002053, name: 'Hek' },
];

// K-space system classes — the "exits" a wormhole chain can drop you into.
const KSPACE_EXIT_CLASSES = new Set(['HS', 'LS', 'NS']);

interface ExitIntel {
  pathNames:   string[];                              // home … exit, inclusive
  whJumps:     number;                                // wormhole ('standard') hops in that path
  gateJumps:   number;                                // in-chain gate / Ansiblex hops (non-wormhole)
  maxShipSize: string;                                // tightest wormhole on the route (largest ship that fits)
  hub:         { name: string; jumps: number } | null; // nearest trade hub by stargate
  total:       number;                                // whJumps + gateJumps + hub jumps
}

// Routing intel for a k-space exit newly revealed on a map: the shortest
// wormhole-chain path from the map's home to the exit (BFS over the map's live
// connections), plus the nearest trade hub by stargate jumps from the exit.
// Returns null when the map has no home or the exit isn't reachable from it —
// callers then fall back to the plain connection embed.
async function computeExitIntel(mapId: string, exitNodeId: string): Promise<ExitIntel | null> {
  const [sysRes, connRes] = await Promise.all([
    db.query<{ id: string; name: string; eve_system_id: number | null; is_home: boolean }>(
      `SELECT id, name, eve_system_id, is_home FROM map_systems WHERE map_id = $1`, [mapId]),
    db.query<{ id: string; source_id: string; target_id: string; connection_type: string }>(
      `SELECT id, source_id, target_id, connection_type FROM map_connections WHERE map_id = $1 AND broken = FALSE`, [mapId]),
  ]);

  const nodes = new Map<string, { name: string; eve: number | null }>();
  let homeId: string | null = null;
  for (const s of sysRes.rows) {
    nodes.set(s.id, { name: s.name, eve: s.eve_system_id });
    if (s.is_home && homeId === null) homeId = s.id; // first home wins
  }
  if (homeId === null || !nodes.has(exitNodeId)) return null;

  // Undirected adjacency over the map's un-broken connections, plus each edge's
  // type so chain hops can be split into wormhole vs gate below.
  const adj = new Map<string, string[]>();
  const edgeType = new Map<string, string>();         // "a|b" (both directions) -> connection_type
  const edgeConn = new Map<string, string>();         // "a|b" -> connection id (for its size)
  const link = (a: string, b: string, type: string, id: string) => {
    const l = adj.get(a); if (l) l.push(b); else adj.set(a, [b]);
    edgeType.set(`${a}|${b}`, type);
    edgeConn.set(`${a}|${b}`, id);
  };
  for (const c of connRes.rows) {
    link(c.source_id, c.target_id, c.connection_type, c.id);
    link(c.target_id, c.source_id, c.connection_type, c.id);
  }

  // BFS home → exit, tracking predecessors to rebuild the shortest path.
  const prev = new Map<string, string>();
  const seen = new Set<string>([homeId]);
  const queue: string[] = [homeId];
  let head = 0;
  let found = homeId === exitNodeId;
  while (head < queue.length && !found) {
    const cur = queue[head++];
    for (const n of adj.get(cur) ?? []) {
      if (seen.has(n)) continue;
      seen.add(n);
      prev.set(n, cur);
      if (n === exitNodeId) { found = true; break; }
      queue.push(n);
    }
  }
  if (!found) return null;

  const idPath: string[] = [];
  for (let cur: string | undefined = exitNodeId; cur !== undefined; cur = prev.get(cur)) {
    idPath.push(cur);
    if (cur === homeId) break;
  }
  idPath.reverse();
  const pathNames = idPath.map((id) => nodes.get(id)?.name ?? '?');
  // Split the chain hops: a 'standard' link is a wormhole jump; a 'gate'
  // (stargate) or 'jumpgate' (Ansiblex) link is a gate jump — so a chain that
  // crosses k-space by gate isn't miscounted as wormholes. Collect the wormhole
  // hops' sizes so the tightest (largest ship that fits the whole trip) shows.
  let whJumps = 0, gateJumps = 0;
  const whConnIds: string[] = [];
  for (let i = 1; i < idPath.length; i++) {
    const key = `${idPath[i - 1]}|${idPath[i]}`;
    if (edgeType.get(key) === 'standard') {
      whJumps++;
      const id = edgeConn.get(key);
      if (id) whConnIds.push(id);
    } else {
      gateJumps++;
    }
  }
  const maxShipSize = chainMaxSize(await holeSizes(whConnIds));

  // Nearest trade hub by stargate jumps from the exit's eve system.
  const exitEve = nodes.get(exitNodeId)?.eve ?? null;
  const hub = exitEve != null ? await nearestTradeHub(exitEve) : null;
  return { pathNames, whJumps, gateJumps, maxShipSize, hub, total: whJumps + gateJumps + (hub?.jumps ?? 0) };
}

// Nearest trade hub to a k-space system by stargate jumps, or null if none is
// reachable (or the route graph is unavailable). Used both by the rich exit
// intel and by the plain connection embed when an endpoint is k-space.
async function nearestTradeHub(exitEve: number): Promise<{ name: string; jumps: number } | null> {
  const routes = await shortestRoutes(exitEve, TRADE_HUBS.map((h) => h.id), 'shortest');
  let hub: { name: string; jumps: number } | null = null;
  for (const h of TRADE_HUBS) {
    const entry = routes[h.id];
    if (entry && (hub === null || entry.jumps < hub.jumps)) hub = { name: h.name, jumps: entry.jumps };
  }
  return hub;
}

interface KspaceExitPick {
  nodeId: string; name: string; region: string | null; security: number;
  connectedName: string; connectedClass: string;
}

// Choose which endpoint of a connection to treat as the k-space EXIT for the
// rich routing embed, or null when neither qualifies. An endpoint qualifies when
// it's HS/LS/NS with a known security at/above the org's minimum. When both
// sides qualify (e.g. HS↔HS) the home endpoint is never the exit; failing that
// the higher-security side wins. The other endpoint is the connected-to wormhole.
function pickKspaceExit(r: {
  sourceId: string; targetId: string; a: string; b: string; classA: string; classB: string;
  regionA: string | null; regionB: string | null; secA: number | null; secB: number | null;
  homeA: boolean; homeB: boolean; exitsMinSecurity: number;
}): KspaceExitPick | null {
  const qualifies = (cls: string, sec: number | null): boolean =>
    KSPACE_EXIT_CLASSES.has(cls) && sec != null && sec >= r.exitsMinSecurity;
  const aOk = qualifies(r.classA, r.secA);
  const bOk = qualifies(r.classB, r.secB);
  if (!aOk && !bOk) return null;

  const sideA: KspaceExitPick = { nodeId: r.sourceId, name: r.a, region: r.regionA, security: r.secA as number, connectedName: r.b, connectedClass: r.classB };
  const sideB: KspaceExitPick = { nodeId: r.targetId, name: r.b, region: r.regionB, security: r.secB as number, connectedName: r.a, connectedClass: r.classA };
  if (aOk && !bOk) return sideA;
  if (bOk && !aOk) return sideB;
  // Both qualify: prefer the non-home side, else the higher-security one.
  if (r.homeA && !r.homeB) return sideB;
  if (r.homeB && !r.homeA) return sideA;
  return (r.secB as number) > (r.secA as number) ? sideB : sideA;
}

// The k-space endpoint whose nearest trade hub the plain connection embed should
// report — the exit you'd travel to. When exactly one side is k-space it's that
// side; when both are (e.g. a NS↔HS static) the non-home side, then the
// higher-security one. Wormhole-only connections have no hub, so return null.
function kspaceHubEve(r: {
  classA: string; classB: string; eveA: number | null; eveB: number | null;
  homeA: boolean; homeB: boolean; secA: number | null; secB: number | null;
}): number | null {
  const aOk = KSPACE_EXIT_CLASSES.has(r.classA) && r.eveA != null;
  const bOk = KSPACE_EXIT_CLASSES.has(r.classB) && r.eveB != null;
  if (aOk && !bOk) return r.eveA;
  if (bOk && !aOk) return r.eveB;
  if (aOk && bOk) {
    if (r.homeA && !r.homeB) return r.eveB;
    if (r.homeB && !r.homeA) return r.eveA;
    return (r.secB ?? 0) > (r.secA ?? 0) ? r.eveB : r.eveA;
  }
  return null;
}

// Which end of a connection is Thera or Turnur, if either: the hub's name and
// the system on the other side. Turnur is classed low-sec in the SDE, so it's
// recognised by name.
function theraSide(r: {
  a: string; b: string; classA: string; classB: string; regionA: string | null; regionB: string | null;
}): { hub: string; other: string; otherClass: string; otherRegion: string | null } | null {
  const isHub = (name: string, cls: string) => cls === 'Thera' || name === 'Thera' || name === 'Turnur';
  if (isHub(r.a, r.classA)) return { hub: r.a, other: r.b, otherClass: r.classB, otherRegion: r.regionB };
  if (isHub(r.b, r.classB)) return { hub: r.b, other: r.a, otherClass: r.classA, otherRegion: r.regionA };
  return null;
}

// A pilot just marked a wormhole end of life (or less). Tells the org's
// connections channel, when it has asked for EOL pings. Same gates as the
// new-connection broadcast: org map, not excluded, region filter, wormholes only.
const EOL_STATUSES = new Set(['eol', 'lessThan4h', 'lessThan1h']);
const EOL_LABEL: Record<string, string> = { eol: 'Under 4 hours', lessThan4h: 'Under 4 hours', lessThan1h: 'Under 1 hour' };
function maybeBroadcastEol(meta: MapMeta, mapId: string, connId: string, status: string, actor: string | null): void {
  if (!hasOrg(meta)) return;
  db.query<{
    connType: string; whType: string | null; a: string; b: string; regionA: string | null; regionB: string | null;
    mapName: string; mapEnabled: boolean; allRegions: boolean; regions: string[];
    connectionsWebhook: string | null; notifyEol: boolean;
  }>(
    `SELECT c.connection_type AS "connType", c.wh_type AS "whType",
            a.name AS a, b.name AS b, a.region_name AS "regionA", b.region_name AS "regionB",
            m.name AS "mapName", m.discord_notify AS "mapEnabled",
            ${DISCORD_SETTINGS_COLS}
       FROM map_connections c
       JOIN maps m ON m.id = c.map_id
       JOIN map_systems a ON a.id = c.source_id
       JOIN map_systems b ON b.id = c.target_id
       ${DISCORD_SETTINGS_JOIN}
      WHERE c.id = $1 AND c.map_id = $2`,
    [connId, mapId],
  ).then(({ rows }) => {
    const r = rows[0];
    if (!r || r.connType !== 'standard') return;
    if (!r.connectionsWebhook || !r.notifyEol) return;
    if (!r.mapEnabled) { discordLog.info(`EOL ${r.a} <-> ${r.b} suppressed — map "${r.mapName}" is excluded from Discord`); return; }
    if (!regionAllowed(r.allRegions, r.regions, [r.regionA, r.regionB])) {
      discordLog.info(`EOL ${r.a} <-> ${r.b} suppressed — neither region (${r.regionA ?? '?'} / ${r.regionB ?? '?'}) in the org filter`);
      return;
    }
    notifyDiscord(r.connectionsWebhook, eolEmbed({
      a: r.a, b: r.b, whType: r.whType, status: EOL_LABEL[status] ?? status, mapName: r.mapName, actor,
    }));
  }).catch((e) => discordLog.warn(`EOL dispatch query failed: ${(e as Error).message}`));
}

// Broadcast a wormhole connection — at most once per connection. Keyed on the
// connection id (not just its endpoints) so it can be re-checked whenever the
// connection changes: created by a jump (sig already present), created manually
// then backed by a sig later, or its type filled in by auto-detect. The
// `discord_notified` flag is set only on a real send, so a connection that is
// suppressed now (no backing sig yet) can still fire once the sig arrives, and
// one already sent never re-broadcasts.
function maybeBroadcastConnection(meta: MapMeta, mapId: string, connId: string, actor: string | null): void {
  if (!hasOrg(meta)) return; // personal map — never notifies
  db.query<{
    sourceId: string; targetId: string; connType: string; notified: boolean; notifiedKnown: boolean; size: string | null; whType: string | null;
    a: string; b: string; classA: string; classB: string; regionA: string | null; regionB: string | null;
    eveA: number | null; eveB: number | null; secA: number | null; secB: number | null; homeA: boolean; homeB: boolean;
    mapName: string; mapEnabled: boolean; allRegions: boolean; regions: string[];
    whTypes: string[]; whClasses: string[]; whSizes: string[]; connectionsWebhook: string | null; exitsMinSecurity: number;
    notifyExits: boolean; notifyThera: boolean;
  }>(
    `SELECT c.source_id AS "sourceId", c.target_id AS "targetId", c.connection_type AS "connType",
            c.discord_notified AS "notified", c.discord_notified_known AS "notifiedKnown", c.size, c.wh_type AS "whType",
            a.name AS a, b.name AS b, a.system_class AS "classA", b.system_class AS "classB",
            a.region_name AS "regionA", b.region_name AS "regionB",
            a.eve_system_id AS "eveA", b.eve_system_id AS "eveB",
            ssa.security::float8 AS "secA", ssb.security::float8 AS "secB",
            a.is_home AS "homeA", b.is_home AS "homeB",
            m.name AS "mapName", m.discord_notify AS "mapEnabled",
            ${DISCORD_SETTINGS_COLS},
            COALESCE(cds.wh_types,   ads.wh_types,   '{}'::text[]) AS "whTypes",
            COALESCE(cds.wh_classes, ads.wh_classes, '{}'::text[]) AS "whClasses",
            COALESCE(cds.wh_sizes,   ads.wh_sizes,   '{}'::text[]) AS "whSizes"
       FROM map_connections c
       JOIN maps m ON m.id = c.map_id
       JOIN map_systems a ON a.id = c.source_id
       JOIN map_systems b ON b.id = c.target_id
       LEFT JOIN solar_systems ssa ON ssa.id = a.eve_system_id
       LEFT JOIN solar_systems ssb ON ssb.id = b.eve_system_id
       ${DISCORD_SETTINGS_JOIN}
      WHERE c.id = $1 AND c.map_id = $2`,
    [connId, mapId],
  ).then(async ({ rows }) => {
    const r = rows[0];
    if (!r) { discordLog.warn(`connection dispatch: connection ${connId} not found`); return; }
    // Broadcast at most twice: once when the hole is first confirmed (even as an
    // unknown K162), then once more when its real type becomes known. Once we've
    // announced a known type, never again.
    if (r.notified && r.notifiedKnown) return;
    if (r.connType !== 'standard') return; // gate / Ansiblex / jump-bridge
    if (!r.connectionsWebhook) { discordLog.info(`connection ${r.a} <-> ${r.b} suppressed — no connections webhook configured`); return; }
    if (!r.mapEnabled) {
      discordLog.info(`connection ${r.a} <-> ${r.b} suppressed — map "${r.mapName}" is excluded from Discord`);
      return;
    }
    if (!regionAllowed(r.allRegions, r.regions, [r.regionA, r.regionB])) {
      discordLog.info(`connection ${r.a} <-> ${r.b} suppressed — neither region (${r.regionA ?? '?'} / ${r.regionB ?? '?'}) in the org filter`);
      return;
    }
    // Suppress gate / Ansiblex / bridge hops: only broadcast when a scanned
    // wormhole signature plausibly backs the jump (see wormholeEvidence). Left
    // unsent (flag not set) so it can fire once the sig is added.
    const ev = await wormholeEvidence(r.sourceId, r.targetId,
      r.a, arrivalClass(r.classA, r.regionA), r.b, arrivalClass(r.classB, r.regionB));
    if (!ev.backed) {
      discordLog.info(`connection ${r.a} <-> ${r.b} not broadcast yet — no wormhole signature backs it (gate/bridge, or sig not scanned)`);
      return;
    }
    // The resolved hole type and whether we actually know it. A bare K162 (or no
    // code) is "unknown" — its size can't be derived and it may upgrade later.
    const code = (ev.whType || r.whType || '').toUpperCase();
    const known = code !== '' && code !== 'K162';
    // Already announced this hole and its type is still unknown — wait for a real
    // code before pinging again.
    if (r.notified && !known) return;
    // A hole into Thera or Turnur, when the org asked for those: announced as
    // such, whatever the wormhole filters below say.
    const hubSide = theraSide(r);
    if (hubSide && r.notifyThera) {
      const claimed = await db.query(
        `UPDATE map_connections
            SET discord_notified = TRUE, discord_notified_known = discord_notified_known OR $2
          WHERE id = $1 AND (discord_notified = FALSE OR (discord_notified_known = FALSE AND $2))`,
        [connId, known]);
      if (claimed.rowCount === 0) return;
      const size = known ? ((await whSizeForCode(code)) ?? r.size ?? null) : null;
      notifyDiscord(r.connectionsWebhook, theraEmbed({
        hub: hubSide.hub, other: hubSide.other, otherClass: hubSide.otherClass, otherRegion: hubSide.otherRegion,
        whType: ev.whType || r.whType, size: size ? (SIZE_LABEL[size] ?? size) : null,
        mapName: r.mapName, actor,
      }));
      return;
    }
    // Wormhole filters (dest class = the "to" end; size from the type).
    if (!whTypeAllows(r.whTypes, ev.whType)) {
      discordLog.info(`connection ${r.a} <-> ${r.b} suppressed — hole type "${ev.whType || '?'}" not in the org's type filter`);
      return;
    }
    // Turnur is a distinct destination option (like Thera), even though the SDE
    // classes it low-sec — so a Turnur hole matches the 'Turnur' filter.
    const destClass = r.b === 'Turnur' ? 'Turnur' : r.classB;
    if (!whListAllows(r.whClasses, destClass)) {
      discordLog.info(`connection ${r.a} <-> ${r.b} suppressed — dest class "${destClass}" not in the org's class filter`);
      return;
    }
    // Size is derivable only once the type is known (Q003 -> small). A K162 has
    // no known size — show none rather than a misleading default, and fail the
    // size filter open so an unknown hole isn't hidden by it.
    const effSize = known ? ((await whSizeForCode(code)) ?? r.size ?? 'large') : null;
    if (effSize && !whListAllows(r.whSizes, effSize)) {
      discordLog.info(`connection ${r.a} <-> ${r.b} suppressed — size "${effSize}" not in the org's size filter`);
      return;
    }
    // Claim the send atomically: the first broadcast (discord_notified false→true)
    // or the one-time upgrade when the type becomes known (discord_notified_known
    // false→true). Only the row update that actually transitions posts, so
    // concurrent triggers can't double-broadcast the same step.
    const claim = await db.query(
      `UPDATE map_connections
          SET discord_notified = TRUE, discord_notified_known = discord_notified_known OR $2
        WHERE id = $1 AND (discord_notified = FALSE OR (discord_notified_known = FALSE AND $2))`,
      [connId, known]);
    if (claim.rowCount === 0) return; // someone else already claimed this step
    // Choose the embed: a newly revealed k-space exit (HS/LS/NS endpoint whose
    // security is known and at/above the org minimum) that's reachable from the
    // map's home gets the rich routing embed; anything else keeps the plain
    // connection notification. Computing the intel is best-effort — any failure
    // (or an unreachable / home-less exit) falls back to the plain embed so the
    // send still happens.
    try {
      // Off by default: without the opt-in this falls through to the plain
      // connection embed below, so the connection is still announced — it just
      // doesn't get the exit-specific alert and routing intel.
      const exit = r.notifyExits ? pickKspaceExit(r) : null;
      if (exit) {
        const intel = await computeExitIntel(mapId, exit.nodeId);
        if (intel) {
          notifyDiscord(r.connectionsWebhook, kspaceExitEmbed({
            exitName: exit.name, exitRegion: exit.region, exitSecurity: exit.security,
            connectedName: exit.connectedName, connectedClass: exit.connectedClass,
            pathNames: intel.pathNames, whJumps: intel.whJumps, gateJumps: intel.gateJumps,
            maxShipSize: intel.maxShipSize,
            hubName: intel.hub?.name ?? null, hubJumps: intel.hub?.jumps ?? null,
            total: intel.total, mapName: r.mapName, actor,
          }));
          return;
        }
      }
    } catch (e) {
      discordLog.warn(`k-space exit intel failed for ${r.a} <-> ${r.b} (falling back to plain embed): ${(e as Error).message}`);
    }
    // Plain embed still carries the nearest trade hub when one endpoint is
    // k-space (the exit you'd travel to) — best-effort, so a route-graph miss
    // just omits the field rather than dropping the whole notification.
    let hub: { name: string; jumps: number } | null = null;
    const hubEve = kspaceHubEve(r);
    if (hubEve != null) {
      try { hub = await nearestTradeHub(hubEve); }
      catch (e) { discordLog.warn(`trade-hub lookup failed for ${r.a} <-> ${r.b}: ${(e as Error).message}`); }
    }
    notifyDiscord(r.connectionsWebhook, connectionEmbed({
      a: r.a, b: r.b, whType: ev.whType || r.whType,
      size: effSize ? (SIZE_LABEL[effSize] ?? effSize) : null,
      hubName: hub?.name ?? null, hubJumps: hub?.jumps ?? null,
      mapName: r.mapName, actor,
    }));
  }).catch((e) => discordLog.warn(`connection dispatch query failed: ${(e as Error).message}`));
}

// Smallest wormhole size across a chain's hops = the largest ship that can make
// the whole trip. Only 'standard' (wormhole) links constrain it; gates/bridges
// are unlimited, so a gates-only chain reports "Any". `size` is the connection's
// stored jump-size class, same value the new-connection notification reports.
const SIZE_RANK: Record<string, number> = { small: 0, medium: 1, large: 2, xl: 3 };
const SIZE_LABEL: Record<string, string> = { small: 'Small', medium: 'Medium', large: 'Large', xl: 'XL' };
function chainMaxSize(sizes: string[]): string {
  let tightest: string | null = null;
  for (const s of sizes) {
    if (!(s in SIZE_RANK)) continue;
    if (tightest === null || SIZE_RANK[s] < SIZE_RANK[tightest]) tightest = s;
  }
  return tightest ? (SIZE_LABEL[tightest] ?? tightest) : 'Any (gates)';
}

// Each wormhole connection's size for a Discord post, as the map would show it
// once its type is known. The saved size starts at Large and was only updated
// from the hole type when someone opened the connection panel, so an XL hole
// typed from the signature list went out as "Large". Type: the connection's,
// else the scanned signature backing it (wormholeEvidence). Falls back to the
// saved size when no type is known, and holds a hole touching a C1 to Medium
// as the web app does (sizeCapForClasses).
export async function holeSizes(connIds: string[]): Promise<string[]> {
  if (connIds.length === 0) return [];
  const { rows } = await db.query<{
    size: string | null; whType: string | null; sourceId: string; targetId: string;
    a: string; b: string; classA: string | null; classB: string | null;
    regionA: string | null; regionB: string | null;
  }>(
    `SELECT c.size, c.wh_type AS "whType", c.source_id AS "sourceId", c.target_id AS "targetId",
            sa.name AS a, sb.name AS b, sa.system_class AS "classA", sb.system_class AS "classB",
            sa.region_name AS "regionA", sb.region_name AS "regionB"
       FROM map_connections c
       JOIN map_systems sa ON sa.id = c.source_id
       JOIN map_systems sb ON sb.id = c.target_id
      WHERE c.id = ANY($1::uuid[]) AND c.connection_type = 'standard'`,
    [connIds],
  );
  const known = (code: string | null | undefined) => {
    const c = (code ?? '').trim().toUpperCase();
    return c !== '' && c !== 'K162' ? c : null;
  };
  return Promise.all(rows.map(async (r) => {
    let code = known(r.whType);
    if (!code) {
      const ev = await wormholeEvidence(r.sourceId, r.targetId,
        r.a, arrivalClass(r.classA, r.regionA), r.b, arrivalClass(r.classB, r.regionB));
      code = known(ev.whType);
    }
    let size: string | null = (code ? await whSizeForCode(code) : null) ?? r.size;
    const c1 = (r.classA ?? '').toUpperCase() === 'C1' || (r.classB ?? '').toUpperCase() === 'C1';
    if (c1 && size && size in SIZE_RANK && SIZE_RANK[size] > SIZE_RANK.medium) size = 'medium';
    return size ?? '';
  })).then((sizes) => sizes.filter((x) => x !== ''));
}

// Broadcast a saved wormhole chain. Same gates as the other notifications (org
// webhook + per-map opt-out + region filter) plus the notify_chains toggle. The
// region check uses the chain's endpoint systems.
function dispatchChainSaved(
  meta: MapMeta, mapId: string, route: { name: string; systemIds: string[]; connectionIds: string[] }, actor: string | null,
): void {
  if (!hasOrg(meta)) return; // personal map — never notifies
  const startId = route.systemIds[0];
  const endId   = route.systemIds[route.systemIds.length - 1];
  db.query<{
    startName: string; endName: string; startRegion: string | null; endRegion: string | null;
    mapName: string; mapEnabled: boolean; allRegions: boolean; regions: string[]; notifyChains: boolean;
    chainsWebhook: string | null;
  }>(
    `SELECT sn.name AS "startName", en.name AS "endName",
            sn.region_name AS "startRegion", en.region_name AS "endRegion",
            m.name AS "mapName", m.discord_notify AS "mapEnabled",
            ${DISCORD_SETTINGS_COLS}
       FROM maps m
       JOIN map_systems sn ON sn.id = $2
       JOIN map_systems en ON en.id = $3
       ${DISCORD_SETTINGS_JOIN}
      WHERE m.id = $1`,
    [mapId, startId, endId],
  ).then(async ({ rows }) => {
    const r = rows[0];
    if (!r) { discordLog.warn(`chain dispatch: endpoints not found`); return; }
    if (!r.chainsWebhook) { discordLog.info(`chain "${route.name}" suppressed — no chains webhook configured`); return; }
    if (!r.mapEnabled) { discordLog.info(`chain "${route.name}" suppressed — map "${r.mapName}" is excluded from Discord`); return; }
    if (!r.notifyChains) { discordLog.info(`chain "${route.name}" suppressed — chain broadcasts off for this org`); return; }
    if (!regionAllowed(r.allRegions, r.regions, [r.startRegion, r.endRegion])) {
      discordLog.info(`chain "${route.name}" suppressed — neither endpoint region in the org filter`);
      return;
    }
    notifyDiscord(r.chainsWebhook, chainEmbed({
      name:    route.name,
      start:   r.startName,
      end:     r.endName,
      maxSize: chainMaxSize(await holeSizes(route.connectionIds)),
      hops:    route.connectionIds.length,
      mapName: r.mapName,
      actor,
    }));
  }).catch((e) => discordLog.warn(`chain dispatch query failed: ${(e as Error).message}`));
}

// Confirms a system UUID actually belongs to the supplied map; prevents
// cross-map IDOR on signature/structure routes that take a systemId param.
async function verifySystemInMap(res: Response, systemId: string, mapId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `SELECT 1 FROM map_systems WHERE id = $1 AND map_id = $2`,
    [systemId, mapId],
  );
  if (!rowCount) { res.status(404).json({ error: 'System not found' }); return false; }
  return true;
}

// Confirms a connection belongs to the map (cross-map IDOR guard + malformed-uuid
// crash guard), mirroring verifySystemInMap.
async function verifyConnectionInMap(res: Response, connectionId: string, mapId: string): Promise<boolean> {
  if (!UUID_RE.test(connectionId)) { res.status(404).json({ error: 'Connection not found' }); return false; }
  const { rowCount } = await db.query(
    `SELECT 1 FROM map_connections WHERE id = $1 AND map_id = $2`,
    [connectionId, mapId],
  );
  if (!rowCount) { res.status(404).json({ error: 'Connection not found' }); return false; }
  return true;
}

// ── Maps ──────────────────────────────────────────────────────────────────────

const MAX_MAP_NAME_LEN  = 200;
const MAX_BOOKMARK_FMT_LEN = 200;
const MAX_IMPORT_SYSTEMS     = 500;
const MAX_IMPORT_CONNECTIONS = 2000;
const MAX_IMPORT_SIGNATURES  = 10000;

// GET /api/maps
// Resolve the session identity and return the full set of maps the caller can
// see (personal + corp + alliance + shared). Single source for GET /, GET
// /homes, and the closest-systems union route so the three can never drift on
// which maps "belong" to a user.
export async function gatherVisibleMaps(req: Request) {
  const userId         = req.session.userId!;
  const userCorpId     = req.session.userCorpId ?? null;
  const userAllianceId = req.session.userAllianceId ?? null;
  // Personal maps are scoped to the account (owner), so every linked alt sees
  // the same chain. -1 is an impossible owner id (so the clause matches nothing
  // rather than everything) when somehow unauthenticated for ownership.
  const ownerId = (await resolveOwnerId(req)) ?? -1;
  // Need the caller's EVE character id to match against map_shares.
  // One small query up front beats a CTE — there's only one user row.
  const { rows: meRows } = await db.query<{ characterId: number }>(
    `SELECT character_id AS "characterId" FROM users WHERE id = $1`,
    [userId],
  );
  const callerChar = meRows[0]?.characterId ?? null;
  // Visibility query lives in the shared map-read module so the external
  // /api/v1 list returns the identical set.
  return listVisibleMaps({ userId, ownerId, userCorpId, userAllianceId, callerChar });
}

// Just the ids of the caller's visible maps — used to scope map-based route
// overlays (wormhole/Ansiblex chains) to every map the user can see, not one
// active tab. Already access-filtered, so callers need no further getMapAccess.
export async function visibleMapIds(req: Request): Promise<string[]> {
  const rows = await gatherVisibleMaps(req);
  return rows.map((m: { id: string }) => m.id);
}

mapsRouter.get('/', async (req, res) => {
  const userCorpId     = req.session.userCorpId ?? null;
  const userAllianceId = req.session.userAllianceId ?? null;
  const rows = await gatherVisibleMaps(req);
  // The personal cap is per-account and can be raised by ISK donations or an
  // admin adjustment, so report the caller's ACTUAL allowance rather than the
  // deployment default — the client gates "New map" and the "get more maps"
  // prompt on this number.
  const maxMaps = await mapCapFor(await resolveOwnerId(req));

  // Count corp maps for the user's own corp (the per-corp limit applies to
  // each corp independently — Corp A's slots are separate from Corp B's).
  const corpMapCount = (config.corpMode || config.allianceMode) && userCorpId
    ? (await db.query(`SELECT 1 FROM maps WHERE corp_id = $1`, [userCorpId])).rowCount ?? 0
    : 0;
  const allianceMapCount = config.allianceMode && userAllianceId
    ? (await db.query(`SELECT 1 FROM maps WHERE alliance_id = $1`, [userAllianceId])).rowCount ?? 0
    : 0;

  res.json({
    maps: rows,
    maxMaps,
    // Whether to offer "get more maps" at all. Unrestricted installs only, so a
    // corp or alliance deployment never sees the option.
    iskMapsEnabled: config.iskMaps.enabled,
    maxCorpMaps: config.maxCorpMaps,
    corpMapCount,
    maxAllianceMaps: config.maxAllianceMaps,
    allianceMapCount,
  });
});

// Home systems flagged across every map the caller can see. Powers the
// Closest Systems pane's auto-home rows, which are per-user (they must not
// change when the active map tab does). Deduped by eve system id — the same
// home flagged on two maps surfaces once. Registered before GET /:mapId so the
// literal path wins the match.
// GET /api/maps/allowance — what this account may hold and what it has donated.
// Feeds the "Get more maps" modal. Registered above /:mapId so the literal path
// can't be swallowed by the map-id route.
//
// Returns only the CALLER's own figures; donation rows are never exposed to
// anyone else, and the corp/price details are what the modal needs to give
// instructions, not secrets.
mapsRouter.get('/allowance', async (req, res) => {
  const ownerId = await resolveOwnerId(req);
  const a = await mapAllowanceFor(ownerId);
  const donations = a.enabled && ownerId != null
    ? (await db.query(
        `SELECT amount, occurred_at AS "occurredAt"
           FROM isk_donations WHERE owner_id = $1 AND purpose = 'maps'
          ORDER BY occurred_at DESC LIMIT 20`, [ownerId])).rows
    : [];
  // Resolve the recipient corp's NAME server-side rather than shipping a
  // hardcoded string to the client: the corp is deployment config, so a
  // self-hoster pointing this at their own corp gets the right name for free.
  const corpId = config.iskMaps.enabled ? config.iskMaps.corpId : null;
  const names  = corpId ? await resolveEntityNames([corpId]) : null;
  res.json({
    ...a,
    corpId,
    corpName: corpId ? (names?.get(corpId)?.name ?? null) : null,
    donations,
    // With adverts on, an account can send its donations to hiding them
    // instead: the window says so, so ISK meant for maps doesn't go there.
    adFree: adsOn() ? { ...(await adFreeFor(ownerId)), priceIsk: config.ads.freePriceIsk, days: config.ads.freeDays } : null,
  });
});

mapsRouter.get('/homes', async (req, res) => {
  const mapIds = await visibleMapIds(req);
  if (mapIds.length === 0) return res.json({ homes: [] });
  const { rows } = await db.query<{ eveSystemId: number; name: string }>(
    `SELECT DISTINCT ON (ms.eve_system_id)
            ms.eve_system_id AS "eveSystemId", ms.name
       FROM map_systems ms
       JOIN maps m ON m.id = ms.map_id
      WHERE ms.map_id = ANY($1::uuid[])
        AND ms.is_home = TRUE
        AND ms.eve_system_id IS NOT NULL
      ORDER BY ms.eve_system_id, m.name`,
    [mapIds],
  );
  res.json({ homes: rows });
});

// GET /api/maps/with-system/:eveSystemId -- the caller's visible maps that have
// this system on them, by name. The "isn't on this map" notice uses it to offer
// a switch to a map that does have the system the pilot is in. Only maps the
// caller can already see (visibleMapIds), so it reveals nothing new. Registered
// above /:mapId so the literal path wins the match.
mapsRouter.get('/with-system/:eveSystemId', async (req, res) => {
  const eveSystemId = Number(req.params.eveSystemId);
  if (!Number.isInteger(eveSystemId) || eveSystemId <= 0) {
    return res.status(400).json({ error: 'Invalid system id' });
  }
  const mapIds = await visibleMapIds(req);
  if (mapIds.length === 0) return res.json({ maps: [] });
  const { rows } = await db.query<{ id: string; name: string }>(
    `SELECT DISTINCT m.id, m.name
       FROM map_systems ms
       JOIN maps m ON m.id = ms.map_id
      WHERE ms.map_id = ANY($1::uuid[])
        AND ms.eve_system_id = $2
      ORDER BY m.name
      LIMIT 10`,
    [mapIds, eveSystemId],
  );
  res.json({ maps: rows });
});

// POST /api/maps
mapsRouter.post('/', async (req, res) => {
  // Scope is exclusive: alliance takes precedence over corp when both flags are
  // sent. Alliance maps are alliance_admin-only; corp maps need full/admin.
  const isAllianceMap = config.allianceMode && req.body.isAllianceMap === true;
  const isCorpMap     = !isAllianceMap && (config.corpMode || config.allianceMode) && req.body.isCorpMap === true;
  const role          = req.session.role ?? 'readonly';

  // Personal map creation is open to every role — they're scoped to the
  // individual user, so role gating only matters for shared (corp/alliance) maps.
  if (isAllianceMap) {
    if (!isAllianceAdmin(role)) {
      res.status(403).json({ error: 'Alliance map creation requires the alliance admin role' });
      return;
    }
    if (!req.session.userAllianceId) {
      res.status(403).json({ error: 'Cannot create alliance map: user has no alliance affiliation' });
      return;
    }
    const { rowCount } = await db.query(
      `SELECT 1 FROM maps WHERE alliance_id = $1`,
      [req.session.userAllianceId],
    );
    if ((rowCount ?? 0) >= config.maxAllianceMaps) {
      res.status(403).json({ error: 'Maximum alliance maps reached' });
      return;
    }
  } else if (isCorpMap) {
    if (role !== 'full' && !isAdmin(role)) {
      res.status(403).json({ error: 'Corp map creation requires full-edit or admin role' });
      return;
    }
    if (!req.session.userCorpId) {
      res.status(403).json({ error: 'Cannot create corp map: user has no corp affiliation' });
      return;
    }
    const { rowCount } = await db.query(
      `SELECT 1 FROM maps WHERE corp_id = $1`,
      [req.session.userCorpId],
    );
    if ((rowCount ?? 0) >= config.maxCorpMaps) {
      res.status(403).json({ error: 'Maximum corp maps reached' });
      return;
    }
  } else {
    // Per-account personal-map cap, counted by owner. Enforced only here at
    // creation, so an account that merged past the cap keeps its maps and just
    // can't make new ones until it deletes back under.
    const ownerId = await resolveOwnerId(req);
    if (await countPersonalMaps(ownerId) >= await mapCapFor(ownerId)) {
      res.status(403).json({ error: 'Maximum maps reached' });
      return;
    }
  }

  const name       = String(req.body.name ?? 'New Map').slice(0, MAX_MAP_NAME_LEN);
  const corpId     = isCorpMap ? (req.session.userCorpId ?? null) : null;
  const allianceId = isAllianceMap ? (req.session.userAllianceId ?? null) : null;
  const ownerId    = await resolveOwnerId(req);
  // Map-level "Don't track K-space" only applies to corp/alliance maps; force
  // false on personal maps (they keep the per-user nexum.tracking.skipKspace).
  const skipKspace = req.body.skipKspace === true && (isCorpMap || isAllianceMap);

  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO maps (user_id, owner_id, name, corp_id, alliance_id, skip_kspace) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [req.session.userId, ownerId, name, corpId, allianceId, skipKspace],
  );
  res.status(201).json({ id: rows[0].id });
});

// POST /api/maps/:mapId/copy — duplicate a map the caller can read into a new
// map. A read-only corp/alliance map can't be copied. The copy's SCOPE is chosen
// by the caller (isCorpMap / isAllianceMap) independent of the source's scope —
// e.g. copy an alliance map into a new corp map — subject to the same role,
// affiliation and quota rules as POST /. Body: { name, isCorpMap?, isAllianceMap?,
// include: { notes, signatures, structures, anomalies } }.
mapsRouter.post('/:mapId/copy', async (req, res) => {
  const sourceMapId = req.params.mapId;
  const access = await getMapAccess(sourceMapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  // A map that reached the caller via a map_shares grant (someone else's map,
  // shared with them) can only be copied by its owner — a recipient can't fork it.
  if (access.accessKind === 'shared') {
    res.status(403).json({ error: 'A map shared with you can only be copied by its owner' });
    return;
  }
  if ((access.accessKind === 'corp_member' || access.accessKind === 'alliance_member') && authUser(req).role === 'readonly') {
    res.status(403).json({ error: 'Read-only corp/alliance maps cannot be copied' });
    return;
  }

  // Target scope — exclusive, alliance wins over corp, same rules as POST /.
  const role          = req.session.role ?? 'readonly';
  const isAllianceMap = config.allianceMode && req.body.isAllianceMap === true;
  const isCorpMap     = !isAllianceMap && (config.corpMode || config.allianceMode) && req.body.isCorpMap === true;

  if (isAllianceMap) {
    if (!isAllianceAdmin(role)) {
      res.status(403).json({ error: 'Alliance map creation requires the alliance admin role' }); return;
    }
    if (!req.session.userAllianceId) {
      res.status(403).json({ error: 'Cannot create alliance map: user has no alliance affiliation' }); return;
    }
    const { rowCount } = await db.query(`SELECT 1 FROM maps WHERE alliance_id = $1`, [req.session.userAllianceId]);
    if ((rowCount ?? 0) >= config.maxAllianceMaps) { res.status(403).json({ error: 'Maximum alliance maps reached' }); return; }
  } else if (isCorpMap) {
    if (role !== 'full' && !isAdmin(role)) {
      res.status(403).json({ error: 'Corp map creation requires full-edit or admin role' }); return;
    }
    if (!req.session.userCorpId) {
      res.status(403).json({ error: 'Cannot create corp map: user has no corp affiliation' }); return;
    }
    const { rowCount } = await db.query(`SELECT 1 FROM maps WHERE corp_id = $1`, [req.session.userCorpId]);
    if ((rowCount ?? 0) >= config.maxCorpMaps) { res.status(403).json({ error: 'Maximum corp maps reached' }); return; }
  } else {
    const oid = await resolveOwnerId(req);
    if (await countPersonalMaps(oid) >= await mapCapFor(oid)) { res.status(403).json({ error: 'Maximum maps reached' }); return; }
  }

  const name = String(req.body.name ?? '').trim().slice(0, MAX_MAP_NAME_LEN);
  if (!name) { res.status(400).json({ error: 'Name is required' }); return; }

  const ownerId    = await resolveOwnerId(req);
  const corpId     = isCorpMap     ? (req.session.userCorpId ?? null)     : null;
  const allianceId = isAllianceMap ? (req.session.userAllianceId ?? null) : null;

  const inc = (req.body.include ?? {}) as Record<string, unknown>;
  try {
    const newId = await copyMap({
      sourceMapId, name, ownerId, userId: req.session.userId!, corpId, allianceId,
      include: {
        notes:      inc.notes === true,
        signatures: inc.signatures === true,
        structures: inc.structures === true,
        anomalies:  inc.anomalies === true,
        drawings:   inc.drawings === true,
      },
    });
    res.status(201).json({ id: newId });
  } catch (err) {
    log.error('Map copy failed:', err);
    res.status(500).json({ error: 'Map copy failed' });
  }
});

// POST /api/maps/from-region — create a new map pre-populated with an entire
// K-space region: every system positioned by its EVE coordinates (Dotlan-style
// projection of x/z) plus all intra-region stargate links. Blank-map creation
// stays on POST /api/maps; this is only the seeded path. See
// region_map_feature.md.
mapsRouter.post('/from-region', async (req, res) => {
  const body     = req.body as { regionId?: unknown; name?: unknown; isCorpMap?: unknown; isAllianceMap?: unknown; skipKspace?: unknown };
  const regionId = Number(body.regionId);
  if (!Number.isInteger(regionId)) { res.status(400).json({ error: 'regionId is required' }); return; }

  const isAllianceMap = config.allianceMode && body.isAllianceMap === true;
  const isCorpMap     = !isAllianceMap && (config.corpMode || config.allianceMode) && body.isCorpMap === true;
  const role          = req.session.role ?? 'readonly';

  // Quota + role — mirrors POST /api/maps and /import.
  if (isAllianceMap) {
    if (!isAllianceAdmin(role)) {
      res.status(403).json({ error: 'Alliance map creation requires the alliance admin role' }); return;
    }
    if (!req.session.userAllianceId) {
      res.status(403).json({ error: 'Cannot create alliance map: user has no alliance affiliation' }); return;
    }
    const { rowCount } = await db.query(`SELECT 1 FROM maps WHERE alliance_id = $1`, [req.session.userAllianceId]);
    if ((rowCount ?? 0) >= config.maxAllianceMaps) { res.status(403).json({ error: 'Maximum alliance maps reached' }); return; }
  } else if (isCorpMap) {
    if (role !== 'full' && !isAdmin(role)) {
      res.status(403).json({ error: 'Corp map creation requires full-edit or admin role' }); return;
    }
    if (!req.session.userCorpId) {
      res.status(403).json({ error: 'Cannot create corp map: user has no corp affiliation' }); return;
    }
    const { rowCount } = await db.query(`SELECT 1 FROM maps WHERE corp_id = $1`, [req.session.userCorpId]);
    if ((rowCount ?? 0) >= config.maxCorpMaps) { res.status(403).json({ error: 'Maximum corp maps reached' }); return; }
  } else {
    const oid = await resolveOwnerId(req);
    if (await countPersonalMaps(oid) >= await mapCapFor(oid)) { res.status(403).json({ error: 'Maximum maps reached' }); return; }
  }

  // Region systems (with coordinates) + region name.
  const [sysRes, regionRes] = await Promise.all([
    db.query<{
      id: number; name: string; systemClass: string | null; effect: string | null;
      statics: string[]; x2: number | null; y2: number | null;
    }>(
      `SELECT id, name, class AS "systemClass", effect, statics,
              pos2d_x AS "x2", pos2d_y AS "y2"
         FROM solar_systems WHERE region_id = $1`,
      [regionId],
    ),
    db.query<{ name: string }>(`SELECT name FROM map_regions WHERE id = $1`, [regionId]),
  ]);

  if (sysRes.rows.length === 0)                  { res.status(404).json({ error: 'Region not found or has no systems' }); return; }
  if (sysRes.rows.length > MAX_IMPORT_SYSTEMS)   { res.status(413).json({ error: `Region too large (max ${MAX_IMPORT_SYSTEMS} systems)` }); return; }
  if (sysRes.rows.some((s) => s.x2 === null || s.y2 === null)) {
    res.status(503).json({ error: 'Region coordinates not seeded yet — run `npm run backfill-coords` (or re-run setup-db).' });
    return;
  }

  const regionName = regionRes.rows[0]?.name ?? 'Region';
  const mapName    = String(typeof body.name === 'string' && body.name.trim() ? body.name : regionName).slice(0, MAX_MAP_NAME_LEN);

  // Lay out from CCP's 2D star-map projection (position2D) so stargate-connected
  // systems sit adjacent the way the in-game map / Dotlan show them. Scale is
  // derived from the median nearest-neighbour distance → a target on-screen gap,
  // so typical adjacent systems land ~TARGET_GAP px apart regardless of region.
  // Y is flipped so north is up.
  const pts = sysRes.rows.map((s) => ({ x: s.x2 as number, y: s.y2 as number }));
  const minX = Math.min(...pts.map((p) => p.x));
  const maxY = Math.max(...pts.map((p) => p.y));

  const TARGET_GAP = 220; // px between typical adjacent systems (≈ node width + a 2-square gap)
  let medianNN = 1;
  if (pts.length > 1) {
    const nn = pts.map((a, i) => {
      let best = Infinity;
      for (let j = 0; j < pts.length; j++) {
        if (j === i) continue;
        const dx = a.x - pts[j].x, dy = a.y - pts[j].y;
        const d = dx * dx + dy * dy;
        if (d < best) best = d;
      }
      return Math.sqrt(best);
    }).sort((a, b) => a - b);
    medianNN = nn[Math.floor(nn.length / 2)] || 1;
  }
  const scale = TARGET_GAP / (medianNN > 0 ? medianNN : 1);

  // Project to screen coordinates (flip Y for north-up).
  const coords = sysRes.rows.map((s) => ({
    x: ((s.x2 as number) - minX) * scale,
    y: (maxY - (s.y2 as number)) * scale,
  }));

  // Enforce a minimum gap between nodes. System nodes are much wider than they
  // are tall, so a single circular distance can't space both axes — it leaves
  // horizontal neighbours touching while vertical ones look fine. Instead we
  // separate their *bounding boxes* (positions are top-left corners), keeping at
  // least GRID*2 (two snap-grid squares) of clear space on whichever axis two
  // boxes are closest, resolving each overlap along its shallower axis. Only the
  // too-close pairs move; the rest of the projected layout is preserved.
  const GRID = 20;          // matches the canvas snapGrid={[20,20]}
  const NODE_W = 200;       // assumed rendered node width  (min-width 150 + padding + content)
  const NODE_H = 120;       // assumed rendered node height
  const MIN_X = NODE_W + GRID * 2; // ≥2 grid squares of horizontal gap
  const MIN_Y = NODE_H + GRID * 2; // ≥2 grid squares of vertical gap
  const n = coords.length;
  for (let pass = 0; pass < 20; pass++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = coords[j].x - coords[i].x;
        const dy = coords[j].y - coords[i].y;
        const ox = MIN_X - Math.abs(dx); // >0 ⇒ boxes overlap (incl. gap) in X
        const oy = MIN_Y - Math.abs(dy); // >0 ⇒ boxes overlap (incl. gap) in Y
        if (ox <= 0 || oy <= 0) continue; // already clear on at least one axis
        // Push apart along the shallower axis (smallest move that separates them).
        if (ox <= oy) {
          const s = (dx < 0 ? -1 : 1) * (ox / 2); // dx===0 → push +x
          coords[i].x -= s; coords[j].x += s;
        } else {
          const s = (dy < 0 ? -1 : 1) * (oy / 2); // dy===0 → push +y
          coords[i].y -= s; coords[j].y += s;
        }
        moved = true;
      }
    }
    if (!moved) break;
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const ownerId = await resolveOwnerId(req);
    // K-space tracking policy only applies to corp/alliance maps; false otherwise.
    const skipKspace = body.skipKspace === true && (isCorpMap || isAllianceMap);
    const mapRes = await client.query<{ id: string }>(
      `INSERT INTO maps (user_id, owner_id, name, corp_id, alliance_id, skip_kspace) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [req.session.userId, ownerId, mapName,
       isCorpMap ? (req.session.userCorpId ?? null) : null,
       isAllianceMap ? (req.session.userAllianceId ?? null) : null,
       skipKspace],
    );
    const mapId = mapRes.rows[0].id;

    // Insert systems; remember eve_system_id → new UUID for wiring connections.
    const idByEve = new Map<number, string>();
    const sysCols = 15;
    const sysPh: string[] = []; const sysVals: unknown[] = [];
    sysRes.rows.forEach((s, idx) => {
      const newId = crypto.randomUUID();
      idByEve.set(s.id, newId);
      const { x, y } = coords[idx];
      const base = sysVals.length;
      sysPh.push(`(${Array.from({ length: sysCols }, (_, i) => `$${base + i + 1}`).join(',')})`);
      sysVals.push(
        newId, mapId, s.id, s.name, s.systemClass ?? 'unknown',
        s.effect ?? 'none', s.statics ?? [], regionName, null,
        x, y, 'unknown', false, false, '',
      );
    });
    await client.query(
      `INSERT INTO map_systems
         (id, map_id, eve_system_id, name, system_class, effect, statics, region_name, npc_type,
          position_x, position_y, status, is_home, locked, notes)
       VALUES ${sysPh.join(',')}`,
      sysVals,
    );

    // Intra-region stargates → connections. Each gate has a reverse twin, so
    // dedup by undirected pair; drop self-loops.
    const eveIds = [...idByEve.keys()];
    const gateRes = await client.query<{ a: number; b: number }>(
      `SELECT system_id AS a, destination_system_id AS b
         FROM map_stargates
        WHERE system_id = ANY($1::int[]) AND destination_system_id = ANY($1::int[])`,
      [eveIds],
    );
    const seen = new Set<string>();
    const connPh: string[] = []; const connVals: unknown[] = [];
    for (const g of gateRes.rows) {
      const src = idByEve.get(g.a);
      const tgt = idByEve.get(g.b);
      if (!src || !tgt || src === tgt) continue;
      const key = src < tgt ? `${src}|${tgt}` : `${tgt}|${src}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const base = connVals.length;
      connPh.push(`($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6})`);
      // These come straight from map_stargates, so they ARE in-game gates.
      connVals.push(crypto.randomUUID(), mapId, src, tgt, 'gate', 'large');
    }
    if (connPh.length > 0) {
      await client.query(
        `INSERT INTO map_connections (id, map_id, source_id, target_id, connection_type, size)
         VALUES ${connPh.join(',')}`,
        connVals,
      );
    }

    await client.query('COMMIT');
    res.status(201).json({ id: mapId, systems: sysRes.rows.length, connections: connPh.length });
  } catch (err) {
    await client.query('ROLLBACK');
    log.error('map from-region failed:', err);
    throw err;
  } finally {
    client.release();
  }
});

// POST /api/maps/import
// A full backup can run past the app-wide 2 MB body limit, so this route reads
// its own body (index.ts skips it), with a larger cap. It sits behind the
// router's requireAuth, the origin guard and the rate limiter, so only a
// signed-in user can send one.
const importBodyParser = express.json({ limit: '8mb', inflate: false });

// ── File imports, shared shape ──────────────────────────────────────────────
// Each file importer (nexum backup, Wanderer, Pathfinder, Tripwire) is split
// in two: a prepare step that checks the untrusted file and does its lookups
// (throwing ImportError with the status to send), and a fill step that writes
// the result into a given map inside the caller's transaction. The /import
// routes fill a new map; merge-file fills a throwaway one and merges it.
class ImportError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
interface ImportPlan {
  /** The map's name from the file (or the importer's default). */
  name: string;
  /** Write the import into mapId; returns the counts the client shows. */
  fill: (client: PoolClient, mapId: string, userId: number) => Promise<object>;
}

/** Run an import into a new personal map (the caller has checked the cap). */
async function importToNewMap(
  req: Request, res: Response, ownerId: number | null, prepare: () => Promise<ImportPlan>,
): Promise<void> {
  let plan: ImportPlan;
  try {
    plan = await prepare();
  } catch (err) {
    if (err instanceof ImportError) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const mapRes = await client.query<{ id: string }>(
      `INSERT INTO maps (user_id, owner_id, name) VALUES ($1, $2, $3) RETURNING id`,
      [req.session.userId, ownerId, plan.name],
    );
    const mapId = mapRes.rows[0].id;
    const imported = await plan.fill(client, mapId, req.session.userId!);
    await client.query('COMMIT');
    res.status(201).json({ id: mapId, imported });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** A nexum backup file, as a plan (merge-file; /import keeps its own route,
 *  which also carries the map's settings and corp/alliance scope). */
async function prepareNexumImport(raw: unknown): Promise<ImportPlan> {
  let backup: ReturnType<typeof parseMapBackup>;
  try {
    backup = parseMapBackup(raw);
  } catch (err) {
    if (err instanceof BackupError) throw new ImportError(err.status, err.message);
    throw err;
  }
  return {
    name: backup.name.slice(0, MAX_MAP_NAME_LEN),
    fill: (client, mapId, userId) => restoreMapBackup(client, mapId, backup, userId),
  };
}

mapsRouter.post('/import', importBodyParser, async (req, res) => {
  const importBody     = req.body as Record<string, unknown>;
  const isAllianceImport = config.allianceMode && importBody.isAllianceMap === true;
  const isCorpImport     = !isAllianceImport && (config.corpMode || config.allianceMode) && importBody.isCorpMap === true;
  const role             = req.session.role ?? 'readonly';

  // Quota check against the matching tier — importing a corp/alliance map counts
  // against the corresponding cap, importing a personal map counts against
  // MAX_USER_MAPS. Personal imports are open to every role; corp imports need
  // full/admin; alliance imports need alliance_admin.
  if (isAllianceImport) {
    if (!isAllianceAdmin(role)) {
      res.status(403).json({ error: 'Alliance map import requires the alliance admin role' });
      return;
    }
    if (!req.session.userAllianceId) {
      res.status(403).json({ error: 'Cannot import alliance map: user has no alliance affiliation' });
      return;
    }
    const { rowCount } = await db.query(`SELECT 1 FROM maps WHERE alliance_id = $1`, [req.session.userAllianceId]);
    if ((rowCount ?? 0) >= config.maxAllianceMaps) {
      res.status(403).json({ error: 'Maximum alliance maps reached' });
      return;
    }
  } else if (isCorpImport) {
    if (role !== 'full' && !isAdmin(role)) {
      res.status(403).json({ error: 'Corp map import requires full-edit or admin role' });
      return;
    }
    if (!req.session.userCorpId) {
      res.status(403).json({ error: 'Cannot import corp map: user has no corp affiliation' });
      return;
    }
    const { rowCount } = await db.query(
      `SELECT 1 FROM maps WHERE corp_id = $1`,
      [req.session.userCorpId],
    );
    if ((rowCount ?? 0) >= config.maxCorpMaps) {
      res.status(403).json({ error: 'Maximum corp maps reached' });
      return;
    }
  } else {
    const oid = await resolveOwnerId(req);
    if (await countPersonalMaps(oid) >= await mapCapFor(oid)) {
      res.status(403).json({ error: 'Maximum maps reached' });
      return;
    }
  }

  // Untrusted file: parseMapBackup checks every field and drops what it can't
  // use; only a file that isn't a map at all, or is over the limits, fails.
  let backup: ReturnType<typeof parseMapBackup>;
  try {
    backup = parseMapBackup(importBody);
  } catch (err) {
    if (err instanceof BackupError) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
  const skipKspace = importBody.skipKspace === true;

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const importName = backup.name.slice(0, MAX_MAP_NAME_LEN);
    const ownerId = await resolveOwnerId(req);
    // K-space tracking policy only applies to corp/alliance maps; false otherwise.
    const importSkipKspace = skipKspace && (isCorpImport || isAllianceImport);
    // The importer owns the new map, so its own behaviour settings come across.
    const { settings } = backup;
    const mapRes = await client.query<{ id: string }>(
      `INSERT INTO maps (user_id, owner_id, name, corp_id, alliance_id, skip_kspace,
                         lazy_remove_wormholes, collapse_grace_hours, bookmark_format, site_bookmark_format)
       VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, 0.5), $9, $10) RETURNING id`,
      [req.session.userId, ownerId, importName,
       isCorpImport ? (req.session.userCorpId ?? null) : null,
       isAllianceImport ? (req.session.userAllianceId ?? null) : null,
       importSkipKspace, settings.lazyRemoveWormholes, settings.collapseGraceHours,
       settings.bookmarkFormat, settings.siteBookmarkFormat],
    );
    const mapId = mapRes.rows[0].id;
    const imported = await restoreMapBackup(client, mapId, backup, req.session.userId!);

    await client.query('COMMIT');
    res.status(201).json({ id: mapId, imported });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// GET /api/maps/:mapId/export -- a full backup of the map (see
// services/mapBackup.ts): systems, connections with their clocks and flags,
// signatures, anomalies and structures. Anyone who can open the map can back
// it up; shares, share links, saved routes and jump history stay behind.
mapsRouter.get('/:mapId/export', async (req, res) => {
  const { mapId } = req.params;
  if (!UUID_RE.test(mapId)) { res.status(404).json({ error: 'Map not found' }); return; }
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  // ?include=signatures,anomalies,structures,notes,drawings picks what goes in
  // beside the systems and links; no ?include means all of it, as before.
  const raw = typeof req.query.include === 'string' ? req.query.include : null;
  const want = raw === null ? null : new Set(raw.split(',').map((v) => v.trim()));
  const include = want === null ? BACKUP_INCLUDE_ALL : {
    signatures: want.has('signatures'), anomalies: want.has('anomalies'), structures: want.has('structures'),
    notes: want.has('notes'), drawings: want.has('drawings'),
  };
  const backup = await buildMapBackup(mapId, include);
  if (!backup) { res.status(404).json({ error: 'Map not found' }); return; }
  res.json(backup);
});

// POST /api/maps/:mapId/clip { systemIds } -- the selected systems as a clip
// for the clipboard (services/mapPaste.ts). Read access, like the export it is
// a slice of.
mapsRouter.post('/:mapId/clip', async (req, res) => {
  const { mapId } = req.params;
  if (!UUID_RE.test(mapId)) { res.status(404).json({ error: 'Map not found' }); return; }
  const raw = (req.body as { systemIds?: unknown }).systemIds;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_BACKUP_SYSTEMS) {
    res.status(400).json({ error: 'systemIds must list 1 to 500 systems' }); return;
  }
  const ids = new Set(raw.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)));
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  const backup = await buildMapBackup(mapId);
  if (!backup) { res.status(404).json({ error: 'Map not found' }); return; }
  const { rows: routes } = await db.query<{ name: string; systemIds: string[] }>(
    `SELECT name, system_ids AS "systemIds" FROM map_routes WHERE map_id = $1 ORDER BY sort_order, created_at`, [mapId]);
  const clip = selectClip(backup, ids, routes);
  if (!clip.systems.length) { res.status(400).json({ error: 'None of those systems are on this map' }); return; }
  res.json(clip);
});

// POST /api/maps/:mapId/paste { clip, anchor? } -- fold a clip into this map:
// only what it is missing is added, the map's own systems stay as they are.
// The clip came off a clipboard, so it is parsed like an imported file. Needs
// the same rights as adding systems by hand (topology, lock).
mapsRouter.post('/:mapId/paste', async (req, res) => {
  const { mapId } = req.params;
  if (!UUID_RE.test(mapId)) { res.status(404).json({ error: 'Map not found' }); return; }
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;

  const body = req.body as {
    clip?: unknown; anchor?: { x?: unknown; y?: unknown }; mergeLabels?: unknown; chains?: unknown;
  };
  let clip: ReturnType<typeof parseMapBackup>;
  try {
    clip = parseMapBackup(body.clip);
  } catch (err) {
    if (err instanceof BackupError) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
  if (!clip.systems.length) { res.status(400).json({ error: 'Nothing to paste' }); return; }
  const ax = Number(body.anchor?.x), ay = Number(body.anchor?.y);
  const anchor = Number.isFinite(ax) && Number.isFinite(ay) && Math.abs(ax) < 1e6 && Math.abs(ay) < 1e6
    ? { x: ax, y: ay } : null;

  // An import's extras (labels, chains): untrusted like the clip, so only
  // well-formed chains of short names and known ids get through.
  const chains = Array.isArray(body.chains)
    ? body.chains.slice(0, MAX_PASTE_CHAINS).flatMap((c: unknown) => {
      const o = c as { name?: unknown; systemIds?: unknown };
      if (typeof o?.name !== 'string' || !Array.isArray(o.systemIds) || o.systemIds.length > MAX_BACKUP_SYSTEMS) return [];
      const ids = o.systemIds.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64);
      return ids.length === o.systemIds.length ? [{ name: o.name.slice(0, 100), systemIds: ids }] : [];
    })
    : [];
  const extras = { mergeLabels: body.mergeLabels === true, chains };

  const client = await db.connect();
  let counts: Awaited<ReturnType<typeof pasteIntoMap>>;
  try {
    await client.query('BEGIN');
    counts = await pasteIntoMap(client, mapId, clip, req.session.userId!, anchor, extras);
    await client.query(`UPDATE maps SET updated_at = NOW() WHERE id = $1`, [mapId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    log.error('map paste failed:', err);
    throw err;
  } finally {
    client.release();
  }

  // Like a merge: other viewers re-fetch rather than take a stream of deltas.
  publishToMap(mapId, { type: 'map.resync', actor: req.get('x-client-id') ?? null });
  recordMapAudit(req, mapId, {
    action: 'map.paste', subject: clip.name.slice(0, MAX_MAP_NAME_LEN),
    details: { values: {
      systems: counts.systems, connections: counts.connections, signatures: counts.signatures,
      anomalies: counts.anomalies, structures: counts.structures, labels: counts.labels, chains: counts.chains,
    } },
  });
  res.json(counts);
});

// ── Wanderer import ─────────────────────────────────────────────────────────
// Import a map exported from Wanderer (the other EVE wormhole mapper). Its export
// gives only EVE system ids + a coarse layout + numeric mass/time/size codes. We
// enrich each system's name/class/effect/statics/region from our SDE, classify
// each connection as gate vs wormhole from map_stargates (Wanderer doesn't export
// that), de-overlap the layout for our larger nodes, and create a personal map.
//
// Two shapes. The original (no `version`) gives systems as { id, position, ... }
// and nothing else. Wanderer's current map transfer export ("version": 1) gives
// systems as { solar_system_id, position, custom_name, ... }, connections with
// their type, hole code and a life in hours, and the map's signatures.
// Push overlapping node boxes apart (our nodes are far bigger than Wanderer's),
// preserving relative layout. Same idea as the region seeder.
function deOverlapCoords(coords: Array<{ x: number; y: number }>): void {
  const MIN_X = 240, MIN_Y = 160;
  for (let pass = 0; pass < 20; pass++) {
    let moved = false;
    for (let i = 0; i < coords.length; i++) for (let j = i + 1; j < coords.length; j++) {
      const dx = coords[j].x - coords[i].x, dy = coords[j].y - coords[i].y;
      const ox = MIN_X - Math.abs(dx), oy = MIN_Y - Math.abs(dy);
      if (ox <= 0 || oy <= 0) continue;
      if (ox <= oy) { const s = (dx < 0 ? -1 : 1) * (ox / 2); coords[i].x -= s; coords[j].x += s; }
      else          { const s = (dy < 0 ? -1 : 1) * (oy / 2); coords[i].y -= s; coords[j].y += s; }
      moved = true;
    }
    if (!moved) break;
  }
}

async function prepareWandererImport(raw: unknown): Promise<ImportPlan> {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { name?: unknown; version?: unknown; systems?: unknown; connections?: unknown; signatures?: unknown };
  const systems     = Array.isArray(body.systems) ? (body.systems as WSystem[]) : null;
  const connections = Array.isArray(body.connections) ? (body.connections as WConn[]) : [];
  const signatures  = Array.isArray(body.signatures) ? (body.signatures as WSig[]) : [];
  const v1 = Number(body.version) >= 1;
  if (!systems)                                   { throw new ImportError(400, 'systems must be an array'); }
  if (systems.length > MAX_IMPORT_SYSTEMS)        { throw new ImportError(413, `Too many systems (max ${MAX_IMPORT_SYSTEMS})`); }
  if (connections.length > MAX_IMPORT_CONNECTIONS) { throw new ImportError(413, `Too many connections (max ${MAX_IMPORT_CONNECTIONS})`); }
  if (signatures.length > MAX_IMPORT_SIGNATURES) { throw new ImportError(413, `Too many signatures (max ${MAX_IMPORT_SIGNATURES})`); }

  const eveIds = [...new Set(systems.map(wandererSystemId).filter((n) => !Number.isNaN(n)))];
  if (eveIds.length === 0) { throw new ImportError(400, 'No valid EVE system ids in the file'); }

  // Enrich from the SDE; unknown ids (Abyssal, bad data) are skipped.
  const { rows: sde } = await db.query<{ id: number; name: string; systemClass: string | null; effect: string | null; statics: string[]; regionName: string | null }>(
    `SELECT s.id, s.name, s.class AS "systemClass", s.effect, s.statics, r.name AS "regionName"
       FROM solar_systems s LEFT JOIN map_regions r ON r.id = s.region_id
      WHERE s.id = ANY($1::int[])`,
    [eveIds],
  );
  const sdeById = new Map(sde.map((r) => [r.id, r]));

  // In-game stargate pairs among the imported systems → 'gate'; the rest 'standard'.
  const { rows: gates } = await db.query<{ a: number; b: number }>(
    `SELECT system_id AS a, destination_system_id AS b FROM map_stargates
      WHERE system_id = ANY($1::int[]) AND destination_system_id = ANY($1::int[])`,
    [eveIds],
  );
  const pairKey = (a: number, b: number) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const gatePairs = new Set(gates.map((g) => pairKey(g.a, g.b)));

  // Keep only systems we could enrich; carry their Wanderer layout + fields.
  const kept = systems
    .map((s) => ({ s, eve: wandererSystemId(s) }))
    .filter(({ eve }) => sdeById.has(eve));
  if (kept.length === 0) { throw new ImportError(400, 'None of the systems were recognised (not in the EVE SDE)'); }
  const coords = kept.map(({ s }) => ({ x: Number(s.position?.x) || 0, y: Number(s.position?.y) || 0 }));
  deOverlapCoords(coords);

  const name = String(typeof body.name === 'string' && body.name.trim() ? body.name : 'Imported from Wanderer').slice(0, MAX_MAP_NAME_LEN);
  return {
    name,
    fill: async (client, mapId, userId) => {
      // Systems.
      const idByEve = new Map<number, string>();
      const SYSCOLS = 17;
      const sysPh: string[] = []; const sysVals: unknown[] = [];
      kept.forEach(({ s, eve }, i) => {
        const info = sdeById.get(eve)!;
        if (idByEve.has(eve)) return;   // listed twice
        const newId = crypto.randomUUID();
        idByEve.set(eve, newId);
        // Wanderer's rename (or its temporary name) is a display-only label, as our alias is.
        const rename = [s.custom_name, s.temporary_name]
          .map((v) => (typeof v === 'string' ? v.trim() : '')).find((v) => v && v !== info.name) ?? '';
        const base = sysVals.length;
        sysPh.push(`(${Array.from({ length: SYSCOLS }, (_, k) => `$${base + k + 1}`).join(',')})`);
        sysVals.push(
          newId, mapId, eve, info.name, info.systemClass ?? 'unknown',
          info.effect ?? 'none', info.statics ?? [], info.regionName ?? null, null,
          coords[i].x, coords[i].y, 'unknown', false, s.locked === true,
          typeof s.description === 'string' ? s.description.slice(0, 2000) : '',
          typeof s.tag === 'string' ? s.tag.slice(0, 50) : null,
          rename ? rename.slice(0, 100) : null,
        );
      });
      if (sysPh.length > 0) {
        await client.query(
          `INSERT INTO map_systems
             (id, map_id, eve_system_id, name, system_class, effect, statics, region_name, npc_type,
              position_x, position_y, status, is_home, locked, notes, tag, alias)
           VALUES ${sysPh.join(',')}`,
          sysVals,
        );
      }

      // Connections — only where both endpoints survived; dedup undirected pair.
      const seen = new Set<string>();
      const CONNCOLS = 10;
      const connPh: string[] = []; const connVals: unknown[] = [];
      for (const c of connections) {
        const a = Number(c.source), b = Number(c.target);
        const src = idByEve.get(a), tgt = idByEve.get(b);
        if (!src || !tgt || src === tgt) continue;
        const key = src < tgt ? `${src}|${tgt}` : `${tgt}|${src}`;
        if (seen.has(key)) continue;
        seen.add(key);
        // Version 1 marks Ansiblex bridges (type 2); stargates still come from
        // our own gate table, which the original export needed anyway.
        const type = gatePairs.has(pairKey(a, b)) ? 'gate' : v1 && Number(c.type) === 2 ? 'jumpgate' : 'standard';
        const life = type === 'standard' ? wandererLife(c, v1) : { timeStatus: 'fresh', lifetimeExpiresAt: null };
        const code = type === 'standard' && typeof c.wormhole_type === 'string' ? c.wormhole_type.trim().toUpperCase() : '';
        const base = connVals.length;
        connPh.push(`(${Array.from({ length: CONNCOLS }, (_, k) => `$${base + k + 1}`).join(',')})`);
        connVals.push(
          crypto.randomUUID(), mapId, src, tgt, type,
          W_MASS[Number(c.mass_status)] ?? 'stable',
          life.timeStatus,
          W_SIZE[Number(c.ship_size_type)] ?? 'large',
          life.lifetimeExpiresAt,
          /^[A-Z0-9]{2,8}$/.test(code) ? code : null,
        );
      }
      if (connPh.length > 0) {
        await client.query(
          `INSERT INTO map_connections
             (id, map_id, source_id, target_id, connection_type, mass_status, time_status, size,
              lifetime_expires_at, wh_type)
           VALUES ${connPh.join(',')}`,
          connVals,
        );
      }

      // Signatures (version 1 only carries them): cosmic signatures on systems
      // that came across. Anomalies, structures and ships are left out.
      const SIGCOLS = 8;
      const sigPh: string[] = []; const sigVals: unknown[] = [];
      for (const raw of signatures) {
        const sysId = idByEve.get(Number(raw.solar_system_id));
        const sig = sysId ? wandererSig(raw) : null;
        if (!sysId || !sig) continue;
        const base = sigVals.length;
        sigPh.push(`(${Array.from({ length: SIGCOLS }, (_, k) => `$${base + k + 1}`).join(',')})`);
        sigVals.push(crypto.randomUUID(), sysId, sig.sigId, sig.sigType, sig.name, sig.notes, sig.whType, userId);
      }
      let sigCount = 0;
      if (sigPh.length > 0) {
        const r = await client.query(
          `INSERT INTO map_signatures (id, system_id, sig_id, sig_type, name, notes, wh_type, created_by_user_id)
           VALUES ${sigPh.join(',')}
           ON CONFLICT (system_id, UPPER(sig_id)) WHERE sig_id <> '' DO NOTHING`,
          sigVals,
        );
        sigCount = r.rowCount ?? 0;
      }
      return { systems: sysPh.length, connections: connPh.length, signatures: sigCount, skipped: systems.length - kept.length };
    },
  };
}

mapsRouter.post('/import/wanderer', async (req, res) => {
  const oid = await resolveOwnerId(req);
  if (await countPersonalMaps(oid) >= await mapCapFor(oid)) { res.status(403).json({ error: 'Maximum maps reached' }); return; }
  await importToNewMap(req, res, oid, () => prepareWandererImport(req.body));
});

// ── Pathfinder import ───────────────────────────────────────────────────────
// Pathfinder (exodus4d) has a real export: Map settings -> Export writes
// `JSON.stringify(getMapDataFromClient(['hasId']))` to a .json file, shaped
//   { config: { name, ... }, data: { systems: [...], connections: [...] } }
//
// Systems carry BOTH ids: `systemId` is the EVE one, `id` is Pathfinder's own
// row id — and connections reference the latter, so the two have to be kept
// apart while wiring the edges up.
//
// As with the Wanderer import, the export's own name/class/effect/statics/
// region are ignored in favour of our SDE: it is the same data, and ours is
// the one the rest of the app agrees with. Not in the export at all:
// signatures, system descriptions, and wormhole codes (N062/K162).
const PF_INTEL: Record<number, string> = { 2: 'friendly', 3: 'occupied', 4: 'hostile', 5: 'empty' };
// Pathfinder's link scopes. 'abyssal' has no counterpart here and lands as a
// plain wormhole link, which is what it draws like anyway.
const PF_SCOPE: Record<string, string> = { stargate: 'gate', jumpbridge: 'jumpgate', wh: 'standard', abyssal: 'standard' };
// Connection flags arrive as an array of css-ish type names.
const PF_MASS: Record<string, string> = { wh_reduced: 'destabilized', wh_critical: 'critical' };
const PF_SIZE: Record<string, string> = {
  frigate: 'small', wh_jump_mass_s: 'small', wh_jump_mass_m: 'medium',
  wh_jump_mass_l: 'large', wh_jump_mass_xl: 'xl',
};

interface PfSystem {
  id?: unknown; systemId?: unknown; alias?: unknown; locked?: unknown;
  status?: { id?: unknown }; position?: { x?: unknown; y?: unknown };
}
interface PfConn { source?: unknown; target?: unknown; scope?: unknown; type?: unknown }

async function preparePathfinderImport(raw: unknown): Promise<ImportPlan> {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { name?: unknown; config?: { name?: unknown }; data?: unknown; systems?: unknown; connections?: unknown };
  // Accept the file as exported, and also a pre-unwrapped `data` object.
  const data = (body.data && typeof body.data === 'object' ? body.data : body) as { systems?: unknown; connections?: unknown };
  const systems = Array.isArray(data.systems) ? (data.systems as PfSystem[]) : null;
  const conns   = Array.isArray(data.connections) ? (data.connections as PfConn[]) : [];
  if (!systems)                             { throw new ImportError(400, 'No systems in that file — is it a Pathfinder export?'); }
  if (systems.length > MAX_IMPORT_SYSTEMS)  { throw new ImportError(413, `Too many systems (max ${MAX_IMPORT_SYSTEMS})`); }
  if (conns.length > MAX_IMPORT_CONNECTIONS) { throw new ImportError(413, `Too many connections (max ${MAX_IMPORT_CONNECTIONS})`); }


  const eveOf = (s: PfSystem) => Number(s.systemId);
  const eveIds = [...new Set(systems.map(eveOf).filter((n) => Number.isInteger(n) && n > 0))];
  if (eveIds.length === 0) { throw new ImportError(400, 'No valid EVE system ids in that file'); }

  const { rows: sde } = await db.query<{ id: number; name: string; systemClass: string | null; effect: string | null; statics: string[]; regionName: string | null }>(
    `SELECT s.id, s.name, s.class AS "systemClass", s.effect, s.statics, r.name AS "regionName"
       FROM solar_systems s LEFT JOIN map_regions r ON r.id = s.region_id
      WHERE s.id = ANY($1::int[])`,
    [eveIds],
  );
  const sdeById = new Map(sde.map((r) => [r.id, r]));

  // One row per EVE system: a Pathfinder map can't hold the same system twice,
  // but a hand-edited file could.
  const seenEve = new Set<number>();
  const kept: Array<{ s: PfSystem; eve: number }> = [];
  for (const s of systems) {
    const eve = eveOf(s);
    if (!Number.isInteger(eve) || !sdeById.has(eve) || seenEve.has(eve)) continue;
    seenEve.add(eve);
    kept.push({ s, eve });
  }
  if (kept.length === 0) { throw new ImportError(400, 'None of the systems were recognised (not in the EVE SDE)'); }

  // Pathfinder's nodes are smaller than ours, so its spacing has to be opened
  // out — same treatment the Wanderer layout gets.
  const coords = kept.map(({ s }) => ({ x: Number(s.position?.x) || 0, y: Number(s.position?.y) || 0 }));
  deOverlapCoords(coords);

  const fromFile = typeof body.name === 'string' && body.name.trim() ? body.name
    : (typeof body.config?.name === 'string' && body.config.name.trim() ? body.config.name : 'Imported from Pathfinder');
  const name = String(fromFile).slice(0, MAX_MAP_NAME_LEN);
  return {
    name,
    fill: async (client, mapId, userId) => {
      // Connections address systems by Pathfinder's own row id, not the EVE one.
      const idByPf = new Map<string, string>();
      const SYSCOLS = 15;
      const sysPh: string[] = []; const sysVals: unknown[] = [];
      kept.forEach(({ s, eve }, i) => {
        const info = sdeById.get(eve)!;
        const newId = crypto.randomUUID();
        if (s.id != null) idByPf.set(String(s.id), newId);
        // Pathfinder's alias is a display-only rename, the same thing ours is, so
        // it maps straight across. It defaults to the system's own name, which
        // would just be a rename to what it is already called.
        const alias = typeof s.alias === 'string' ? s.alias.trim() : '';
        const base = sysVals.length;
        sysPh.push(`(${Array.from({ length: SYSCOLS }, (_, k) => `$${base + k + 1}`).join(',')})`);
        sysVals.push(
          newId, mapId, eve, info.name, info.systemClass ?? 'unknown',
          info.effect ?? 'none', info.statics ?? [], info.regionName ?? null, null,
          coords[i].x, coords[i].y, 'unknown', false, s.locked === true || s.locked === 1,
          alias && alias !== info.name ? alias.slice(0, 100) : null,
        );
      });
      await client.query(
        `INSERT INTO map_systems
           (id, map_id, eve_system_id, name, system_class, effect, statics, region_name, npc_type,
            position_x, position_y, status, is_home, locked, alias)
         VALUES ${sysPh.join(',')}`,
        sysVals,
      );

      // Intel is a separate pass: most systems carry none, so a second statement
      // for the few that do beats widening every row.
      const intelRows = kept
        .map(({ s }) => ({ id: s.id != null ? idByPf.get(String(s.id)) : undefined, intel: PF_INTEL[Number(s.status?.id)] }))
        .filter((r): r is { id: string; intel: string } => !!r.id && !!r.intel);
      for (const r of intelRows) {
        await client.query(`UPDATE map_systems SET intel = $1 WHERE id = $2`, [r.intel, r.id]);
      }

      const CONNCOLS = 8;
      const connPh: string[] = []; const connVals: unknown[] = [];
      const seenPair = new Set<string>();
      for (const c of conns) {
        const src = idByPf.get(String(c.source)), tgt = idByPf.get(String(c.target));
        if (!src || !tgt || src === tgt) continue;
        const key = src < tgt ? `${src}|${tgt}` : `${tgt}|${src}`;
        if (seenPair.has(key)) continue;
        seenPair.add(key);

        const flags = Array.isArray(c.type) ? (c.type as unknown[]).map(String) : [];
        const connType = PF_SCOPE[String(c.scope)] ?? 'standard';
        const isWh = connType === 'standard';
        const mass = flags.map((f) => PF_MASS[f]).find(Boolean) ?? 'stable';
        const size = flags.map((f) => PF_SIZE[f]).find(Boolean) ?? 'large';
        const base = connVals.length;
        connPh.push(`(${Array.from({ length: CONNCOLS }, (_, k) => `$${base + k + 1}`).join(',')})`);
        connVals.push(
          crypto.randomUUID(), mapId, src, tgt, connType,
          isWh ? mass : 'stable',
          size,
          // EOL is a band here, not a flag: record the life it implies and let
          // the bucket be derived, or marking it does nothing (a bare time_status
          // gets recomputed away).
          isWh && flags.includes('wh_eol') ? new Date(Date.now() + 4 * 3_600_000 - 60_000).toISOString() : null,
        );
      }
      if (connPh.length > 0) {
        await client.query(
          `INSERT INTO map_connections
             (id, map_id, source_id, target_id, connection_type, mass_status, size, lifetime_expires_at)
           VALUES ${connPh.join(',')}`,
          connVals,
        );
      }
      return { systems: sysPh.length, connections: connPh.length, intel: intelRows.length,
        skipped: systems.length - kept.length };
    },
  };
}

mapsRouter.post('/import/pathfinder', async (req, res) => {
  const oid = await resolveOwnerId(req);
  if (await countPersonalMaps(oid) >= await mapCapFor(oid)) { res.status(403).json({ error: 'Maximum maps reached' }); return; }
  await importToNewMap(req, res, oid, () => preparePathfinderImport(req.body));
});

// ── Tripwire import ─────────────────────────────────────────────────────────
// Tripwire has no export button, so this takes the JSON its own web client
// receives from `refresh.php?mode=init` (see the console snippet the import
// dialog hands out). Richer than the Wanderer export: it carries signatures and
// each hole's mass/life, so a chain arrives with its scan data intact.
//
// Shapes, per Tripwire's client and the long-standing shortcircuit reader:
//   signatures: { <id>: { id, signatureID: "ABC-123"|"???"|null, systemID, type, name } }
//   wormholes:  { <id>: { initialID, secondaryID, type: "K162"|"GATE"|…,
//                         life: "stable"|"critical", mass: "stable"|"destab"|"critical" } }
// Both are objects keyed by id, but arrive as [] when empty.
//
// System notes come through as
//   notes: { <systemID>: [ { comment, createdByName } ], "0": [ …sticky… ] }
// with `origin` naming the system the snippet was run from. Pastes made before
// the snippet collected notes carry neither and still import fine.
//
// A system can arrive on its notes alone. Tripwire has no node list — its map
// is drawn from the wormhole table — so a system someone annotated without ever
// connecting it exists only as a comment row. Dropping those would quietly lose
// exactly the systems a person took the trouble to write about.
const TW_MASS: Record<string, string> = { stable: 'stable', destab: 'destabilized', critical: 'critical' };
// Tripwire's sig categories -> ours. Anything unrecognised lands as 'unknown',
// which is also what its own "unknown until scanned" rows mean.
const TW_SIG_TYPE: Record<string, string> = {
  wormhole: 'wormhole', combat: 'combat', data: 'data', relic: 'relic',
  gas: 'gas', ore: 'ore', ghost: 'ghost',
};

interface TwSig  { id?: unknown; signatureID?: unknown; systemID?: unknown; type?: unknown; name?: unknown }
interface TwHole { initialID?: unknown; secondaryID?: unknown; type?: unknown; life?: unknown; mass?: unknown }
/** Tripwire sends `{}`-keyed maps, or `[]` when empty. Normalise to an array. */
function twValues<T>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  if (v && typeof v === 'object') return Object.values(v as Record<string, T>);
  return [];
}

/**
 * Lay a chain out as breadth-first layers from its busiest system. Tripwire's
 * feed carries no coordinates — it draws a list, not a node graph — so without
 * this every system would land on top of the others. Layers read like a chain,
 * which is what the data usually is; anything fancier is what Untangle is for.
 */
function layoutChain(eveIds: number[], edges: Array<[number, number]>): Map<number, { x: number; y: number }> {
  const adj = new Map<number, number[]>();
  for (const id of eveIds) adj.set(id, []);
  for (const [a, b] of edges) { adj.get(a)?.push(b); adj.get(b)?.push(a); }

  const pos = new Map<number, { x: number; y: number }>();
  const seen = new Set<number>();
  const COL = 260, ROW = 170;
  let nextFreeRow = 0;

  // Busiest system first so the main chain forms the spine; leftover islands
  // (Tripwire keeps stale fragments) start their own rows below it.
  const roots = [...eveIds].sort((a, b) => (adj.get(b)?.length ?? 0) - (adj.get(a)?.length ?? 0));
  for (const root of roots) {
    if (seen.has(root)) continue;
    let layer = [root];
    seen.add(root);
    let depth = 0;
    const startRow = nextFreeRow;
    while (layer.length > 0) {
      layer.forEach((id, i) => pos.set(id, { x: depth * COL, y: (startRow + i) * ROW }));
      nextFreeRow = Math.max(nextFreeRow, startRow + layer.length);
      const next: number[] = [];
      for (const id of layer) {
        for (const n of adj.get(id) ?? []) {
          if (seen.has(n)) continue;
          seen.add(n);
          next.push(n);
        }
      }
      layer = next;
      depth += 1;
    }
    nextFreeRow += 1; // blank row between disconnected fragments
  }
  return pos;
}

async function prepareTripwireImport(raw: unknown): Promise<ImportPlan> {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { name?: unknown; signatures?: unknown; wormholes?: unknown; notes?: unknown; origin?: unknown };
  const sigs  = twValues<TwSig>(body.signatures);
  const holes = twValues<TwHole>(body.wormholes);
  // Systems carrying a note. Resolved with no origin so the map-wide sticky
  // note (key "0") doesn't invent a system of its own.
  const noteSysIds = [...twNotesBySystem(body.notes, null).keys()];
  if (sigs.length === 0 && noteSysIds.length === 0) { throw new ImportError(400, 'No signatures in that data — is it a Tripwire chain?'); }
  if (holes.length > MAX_IMPORT_CONNECTIONS) { throw new ImportError(413, `Too many connections (max ${MAX_IMPORT_CONNECTIONS})`); }

  // Signature rows are keyed by their own id; wormholes point at those ids.
  const sigById = new Map<string, TwSig>();
  for (const sig of sigs) if (sig.id != null) sigById.set(String(sig.id), sig);

  const sysOf = (sigId: unknown): number | null => {
    const sig = sigById.get(String(sigId));
    const n = Number(sig?.systemID);
    return Number.isInteger(n) && n > 0 ? n : null;
  };

  const eveIds = [...new Set([
    ...sigs.map((s) => Number(s.systemID)).filter((n) => Number.isInteger(n) && n > 0),
    ...noteSysIds,
  ])];
  if (eveIds.length === 0)                 { throw new ImportError(400, 'No valid EVE system ids in that data'); }
  if (eveIds.length > MAX_IMPORT_SYSTEMS)  { throw new ImportError(413, `Too many systems (max ${MAX_IMPORT_SYSTEMS})`); }


  const { rows: sde } = await db.query<{ id: number; name: string; systemClass: string | null; effect: string | null; statics: string[]; regionName: string | null }>(
    `SELECT s.id, s.name, s.class AS "systemClass", s.effect, s.statics, r.name AS "regionName"
       FROM solar_systems s LEFT JOIN map_regions r ON r.id = s.region_id
      WHERE s.id = ANY($1::int[])`,
    [eveIds],
  );
  const sdeById = new Map(sde.map((r) => [r.id, r]));
  const kept = eveIds.filter((id) => sdeById.has(id));
  if (kept.length === 0) { throw new ImportError(400, 'None of the systems were recognised (not in the EVE SDE)'); }

  // Edges first — the layout needs them, and both endpoints must have survived.
  const keptSet = new Set(kept);
  const pairKey = (a: number, b: number) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const edges: Array<{ a: number; b: number; hole: TwHole }> = [];
  const seenPair = new Set<string>();
  for (const hole of holes) {
    const a = sysOf(hole.initialID), b = sysOf(hole.secondaryID);
    if (a == null || b == null || a === b) continue;
    if (!keptSet.has(a) || !keptSet.has(b)) continue;
    const key = pairKey(a, b);
    if (seenPair.has(key)) continue;
    seenPair.add(key);
    edges.push({ a, b, hole });
  }

  const pos = layoutChain(kept, edges.map((e) => [e.a, e.b] as [number, number]));

  // System notes, when the snippet was run by a build that collects them.
  // Older pastes simply carry none.
  const originId = Number(body.origin);
  const noteBySys = twNotesBySystem(body.notes, Number.isInteger(originId) && keptSet.has(originId) ? originId : null);

  const name = String(typeof body.name === 'string' && body.name.trim() ? body.name : 'Imported from Tripwire').slice(0, MAX_MAP_NAME_LEN);
  return {
    name,
    fill: async (client, mapId, userId) => {
      const idByEve = new Map<number, string>();
      const SYSCOLS = 14;
      const sysPh: string[] = []; const sysVals: unknown[] = [];
      kept.forEach((eve) => {
        const info = sdeById.get(eve)!;
        const newId = crypto.randomUUID();
        idByEve.set(eve, newId);
        const p = pos.get(eve) ?? { x: 0, y: 0 };
        const base = sysVals.length;
        sysPh.push(`(${Array.from({ length: SYSCOLS }, (_, k) => `$${base + k + 1}`).join(',')})`);
        sysVals.push(
          newId, mapId, eve, info.name, info.systemClass ?? 'unknown',
          info.effect ?? 'none', info.statics ?? [], info.regionName ?? null, null,
          p.x, p.y, 'unknown', false, noteBySys.get(eve) ?? '',
        );
      });
      await client.query(
        `INSERT INTO map_systems
           (id, map_id, eve_system_id, name, system_class, effect, statics, region_name, npc_type,
            position_x, position_y, status, is_home, notes)
         VALUES ${sysPh.join(',')}`,
        sysVals,
      );

      // Connections. A "GATE" hole is Tripwire's way of recording a stargate, so
      // it becomes a gate link with no wormhole code.
      const CONNCOLS = 8;
      const connPh: string[] = []; const connVals: unknown[] = [];
      for (const { a, b, hole } of edges) {
        const rawType = typeof hole.type === 'string' ? hole.type.trim() : '';
        const isGate  = rawType.toUpperCase() === 'GATE';
        const base = connVals.length;
        connPh.push(`(${Array.from({ length: CONNCOLS }, (_, k) => `$${base + k + 1}`).join(',')})`);
        connVals.push(
          crypto.randomUUID(), mapId, idByEve.get(a), idByEve.get(b),
          isGate ? 'gate' : 'standard',
          isGate ? null : (rawType || null),
          isGate ? 'stable' : (TW_MASS[String(hole.mass)] ?? 'stable'),
          // Tripwire's life is stable/critical, where critical means EOL. Ours is
          // an expiry with the band derived from it, so record the band's worth of
          // life rather than the band alone — a band on its own is recomputed away.
          String(hole.life) === 'critical' ? new Date(Date.now() + 4 * 3_600_000 - 60_000).toISOString() : null,
        );
      }
      if (connPh.length > 0) {
        await client.query(
          `INSERT INTO map_connections
             (id, map_id, source_id, target_id, connection_type, wh_type, mass_status, lifetime_expires_at)
           VALUES ${connPh.join(',')}`,
          connVals,
        );
      }

      // Signatures — the reason this import beats a screenshot.
      const SIGCOLS = 6;
      const sigPh: string[] = []; const sigVals: unknown[] = [];
      for (const sig of sigs) {
        const sysId = idByEve.get(Number(sig.systemID));
        if (!sysId) continue;
        // "???" is Tripwire's placeholder for an unscanned id, not a real one.
        const rawSigId = typeof sig.signatureID === 'string' ? sig.signatureID.trim().toUpperCase() : '';
        const sigId = rawSigId && rawSigId !== '???' ? rawSigId.slice(0, 7) : '';
        const type  = TW_SIG_TYPE[String(sig.type).toLowerCase()] ?? 'unknown';
        const base = sigVals.length;
        sigPh.push(`(${Array.from({ length: SIGCOLS }, (_, k) => `$${base + k + 1}`).join(',')})`);
        sigVals.push(
          crypto.randomUUID(), sysId, sigId, type,
          typeof sig.name === 'string' ? sig.name.slice(0, 200) : '',
          userId,
        );
      }
      if (sigPh.length > 0) {
        await client.query(
          `INSERT INTO map_signatures (id, system_id, sig_id, sig_type, name, created_by_user_id)
           VALUES ${sigPh.join(',')}
           ON CONFLICT (system_id, UPPER(sig_id)) WHERE sig_id <> '' DO NOTHING`,
          sigVals,
        );
      }
      return { systems: sysPh.length, connections: connPh.length, signatures: sigPh.length,
        notes: kept.filter((eve) => noteBySys.get(eve)).length,
        skipped: eveIds.length - kept.length };
    },
  };
}

mapsRouter.post('/import/tripwire', async (req, res) => {
  const oid = await resolveOwnerId(req);
  if (await countPersonalMaps(oid) >= await mapCapFor(oid)) { res.status(403).json({ error: 'Maximum maps reached' }); return; }
  await importToNewMap(req, res, oid, () => prepareTripwireImport(req.body));
});

// Merge a source system note into a destination note. Destination is truth:
// fill it if empty, otherwise append the source note under a divider so
// nothing is lost. Returns the new note string, or null when no change is
// needed (source empty, identical, or already contained).
function mergeSystemNote(destNote: string, srcNote: string, srcMapName: string): string | null {
  const d = (destNote ?? '').trim();
  const s = (srcNote ?? '').trim();
  if (!s) return null;
  if (!d) return srcNote;
  if (d === s || d.includes(s)) return null;
  const stamp = new Date().toISOString().slice(0, 10);
  return `${destNote}\n\n--- merged from "${srcMapName}" (${stamp}) ---\n${srcNote}`;
}

// The body of a merge: fold the source map's contents into the destination,
// inside the caller's transaction (see the merge route below for the rules).
// Throws ImportError(413) for a source over the system limit.
async function mergeMapContents(
  client: PoolClient,
  { sourceId, destId, sourceName, include, userId }: {
    sourceId: string; destId: string; sourceName: string; userId: number;
    include: { signatures: boolean; structures: boolean; notes: boolean; drawings?: boolean };
  },
) {
  // ── Load both sides ─────────────────────────────────────────────────
  // Sequential awaits, not Promise.all: these all run on the ONE pooled
  // transaction client, which node-pg already serialises — and the concurrent
  // form ("client.query while the client is executing a query") is deprecated
  // and removed in pg@9. Same in-transaction snapshot either way.
  const destSysRes = await client.query<{ id: string; eveSystemId: number | null; name: string; notes: string; x: number; y: number }>(
    `SELECT id, eve_system_id AS "eveSystemId", name, notes, position_x AS x, position_y AS y
       FROM map_systems WHERE map_id = $1`, [destId]);
  const destConnRes = await client.query<{ sourceId: string; targetId: string }>(
    `SELECT source_id AS "sourceId", target_id AS "targetId" FROM map_connections WHERE map_id = $1`, [destId]);
  const srcSysRes = await client.query<{
    id: string; eveSystemId: number | null; name: string; systemClass: string; effect: string;
    statics: string[]; regionName: string | null; npcType: string | null; x: number; y: number;
    status: string; notes: string;
  }>(
    `SELECT id, eve_system_id AS "eveSystemId", name, system_class AS "systemClass", effect, statics,
            region_name AS "regionName", npc_type AS "npcType", position_x AS x, position_y AS y, status, notes
       FROM map_systems WHERE map_id = $1`, [sourceId]);
  const srcConnRes = await client.query<{
    sourceId: string; targetId: string; sourceHandle: string | null; targetHandle: string | null;
    connectionType: string; massStatus: string | null; timeStatus: string | null; size: string; whType: string | null;
    lifetimeExpiresAt: Date | null;
  }>(
    `SELECT source_id AS "sourceId", target_id AS "targetId", source_handle AS "sourceHandle",
            target_handle AS "targetHandle", connection_type AS "connectionType",
            mass_status AS "massStatus", time_status AS "timeStatus", size, wh_type AS "whType",
            lifetime_expires_at AS "lifetimeExpiresAt"
       FROM map_connections WHERE map_id = $1`, [sourceId]);

  if (srcSysRes.rows.length > MAX_IMPORT_SYSTEMS) {
    throw new ImportError(413, `Source map too large (max ${MAX_IMPORT_SYSTEMS} systems)`);
  }

  // ── Destination lookup (truth) — keep each system's position so we can
  // align incoming systems into the destination's coordinate frame ────────
  const destByEve  = new Map<number, { id: string; notes: string; x: number; y: number }>();
  const destByName = new Map<string, { id: string; notes: string; x: number; y: number }>();
  let destMaxX = -Infinity, destMinY = Infinity;
  for (const d of destSysRes.rows) {
    const ref = { id: d.id, notes: d.notes, x: d.x, y: d.y };
    if (d.eveSystemId != null) destByEve.set(d.eveSystemId, ref);
    destByName.set(d.name.toLowerCase(), ref);
    destMaxX = Math.max(destMaxX, d.x);
    destMinY = Math.min(destMinY, d.y);
  }
  const hasDest = destSysRes.rows.length > 0;

  // ── Classify source systems: matched (dedup) vs new (to insert) ─────────
  // Collect matched (source position → destination position) pairs so we can
  // fit a transform and drop new systems where they belong relative to the
  // systems both maps share — rather than as a far-away block.
  const idMap = new Map<string, string>();                 // srcSystemId → destSystemId
  const noteMerges: { destSysId: string; notes: string }[] = [];
  const matchedPairs: { sx: number; sy: number; dx: number; dy: number }[] = [];
  const newSystems: { row: typeof srcSysRes.rows[number]; newId: string }[] = [];

  for (const s of srcSysRes.rows) {
    const matched =
      (s.eveSystemId != null ? destByEve.get(s.eveSystemId) : undefined)
      ?? destByName.get(String(s.name).toLowerCase());

    if (matched) {
      idMap.set(s.id, matched.id);
      matchedPairs.push({ sx: s.x, sy: s.y, dx: matched.x, dy: matched.y });
      if (include.notes) {
        const merged = mergeSystemNote(matched.notes, s.notes, sourceName);
        if (merged !== null) noteMerges.push({ destSysId: matched.id, notes: merged });
      }
      continue;
    }
    newSystems.push({ row: s, newId: crypto.randomUUID() });
    idMap.set(s.id, newSystems[newSystems.length - 1].newId);
  }
  const addedSystems = newSystems.length;

  // ── Place the new systems ───────────────────────────────────────────────
  // Preferred: fit translation + uniform scale from the matched pairs (both
  // maps came from the same region projection, so this aligns the incoming
  // layout to the destination's frame). Fallback (no shared systems): drop
  // the source cluster to the right of the destination's bounding box.
  const placed = newSystems.map(({ row, newId }) => ({ row, newId, x: row.x, y: row.y }));
  // The same move for the source's map notes and drawings (below), so they
  // stay beside the systems they were drawn next to.
  let moveNote: (x: number, y: number) => { x: number; y: number } = (x, y) => ({ x, y });
  let noteScale = 1;
  if (matchedPairs.length > 0) {
    let msx = 0, msy = 0, mdx = 0, mdy = 0;
    for (const p of matchedPairs) { msx += p.sx; msy += p.sy; mdx += p.dx; mdy += p.dy; }
    const n = matchedPairs.length;
    msx /= n; msy /= n; mdx /= n; mdy /= n;
    let srcVar = 0, destVar = 0;
    for (const p of matchedPairs) {
      srcVar  += (p.sx - msx) ** 2 + (p.sy - msy) ** 2;
      destVar += (p.dx - mdx) ** 2 + (p.dy - mdy) ** 2;
    }
    // Uniform scale from the ratio of spreads; needs ≥2 spread-ful pairs,
    // else translation-only (the region projection already shares a scale).
    const s = (n >= 2 && srcVar > 0) ? Math.sqrt(destVar / srcVar) : 1;
    for (const p of placed) {
      p.x = s * (p.row.x - msx) + mdx;
      p.y = s * (p.row.y - msy) + mdy;
    }
    moveNote = (x, y) => ({ x: s * (x - msx) + mdx, y: s * (y - msy) + mdy });
    noteScale = s;
  } else if (hasDest) {
    const GAP = 300;
    let srcMinX = Infinity, srcMinY = Infinity;
    for (const s of srcSysRes.rows) { srcMinX = Math.min(srcMinX, s.x); srcMinY = Math.min(srcMinY, s.y); }
    const offsetX = destMaxX + GAP - srcMinX;
    const offsetY = destMinY - srcMinY;
    for (const p of placed) { p.x = p.row.x + offsetX; p.y = p.row.y + offsetY; }
    moveNote = (x, y) => ({ x: x + offsetX, y: y + offsetY });
  }

  // De-overlap the new nodes against the existing (fixed) destination nodes
  // and each other, so aligned positions that land on a neighbour separate
  // out without disturbing the user's existing layout.
  const MIN_DIST = 150;
  const fixed = destSysRes.rows.map((d) => ({ x: d.x, y: d.y }));
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (const a of placed) {
      for (const f of fixed) {
        let dx = a.x - f.x, dy = a.y - f.y, d = Math.hypot(dx, dy);
        if (d === 0) { dx = 1; dy = 0; d = 1; }
        if (d < MIN_DIST) { a.x += dx / d * (MIN_DIST - d); a.y += dy / d * (MIN_DIST - d); moved = true; }
      }
    }
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i], b = placed[j];
        let dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
        if (d === 0) { dx = 1; dy = 0; d = 1; }
        if (d < MIN_DIST) {
          const push = (MIN_DIST - d) / 2, ux = dx / d, uy = dy / d;
          a.x -= ux * push; a.y -= uy * push; b.x += ux * push; b.y += uy * push;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  // ── Insert the new systems ───────────────────────────────────────────────
  const sysCols = 15;
  const sysPlaceholders: string[] = [];
  const sysValues: unknown[] = [];
  for (const { row, newId, x, y } of placed) {
    const base = sysValues.length;
    sysPlaceholders.push(`(${Array.from({ length: sysCols }, (_, i) => `$${base + i + 1}`).join(',')})`);
    sysValues.push(
      newId, destId, row.eveSystemId, row.name, row.systemClass,
      row.effect ?? 'none', row.statics ?? [], row.regionName ?? null, row.npcType ?? null,
      x, y, row.status ?? 'unknown', false, false,
      include.notes ? (row.notes ?? '') : '',
    );
  }

  if (sysPlaceholders.length > 0) {
    await client.query(
      `INSERT INTO map_systems
         (id, map_id, eve_system_id, name, system_class, effect, statics, region_name, npc_type,
          position_x, position_y, status, is_home, locked, notes)
       VALUES ${sysPlaceholders.join(',')}`,
      sysValues,
    );
  }

  // ── Connections: union, seeded with the destination's existing pairs ─
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const seenPair = new Set<string>();
  for (const c of destConnRes.rows) seenPair.add(pairKey(c.sourceId, c.targetId));

  const connCols = 12;
  const connPlaceholders: string[] = [];
  const connValues: unknown[] = [];
  let addedConnections = 0;
  for (const c of srcConnRes.rows) {
    const src = idMap.get(c.sourceId);
    const tgt = idMap.get(c.targetId);
    if (!src || !tgt || src === tgt) continue;
    const key = pairKey(src, tgt);
    if (seenPair.has(key)) continue;
    seenPair.add(key);
    const base = connValues.length;
    connPlaceholders.push(`(${Array.from({ length: connCols }, (_, i) => `$${base + i + 1}`).join(',')})`);
    connValues.push(
      crypto.randomUUID(), destId, src, tgt, c.sourceHandle ?? null, c.targetHandle ?? null,
      c.connectionType ?? 'standard', c.massStatus ?? null, c.timeStatus ?? null, c.size ?? 'large', c.whType ?? null,
      c.lifetimeExpiresAt ?? null,
    );
    addedConnections++;
  }
  if (connPlaceholders.length > 0) {
    await client.query(
      `INSERT INTO map_connections
         (id, map_id, source_id, target_id, source_handle, target_handle,
          connection_type, mass_status, time_status, size, wh_type, lifetime_expires_at)
       VALUES ${connPlaceholders.join(',')}`,
      connValues,
    );
  }

  // ── Border gates: a stargate between a system this merge added and one
  // already on the destination (e.g. the gates where two region maps meet).
  // Neither map had it, as each only knew its own side. Added as gate links,
  // like the gates a region map is built with.
  let addedGates = 0;
  const newByEve = new Map<number, string>();
  for (const p of placed) if (p.row.eveSystemId != null) newByEve.set(p.row.eveSystemId, p.newId);
  if (newByEve.size > 0 && destByEve.size > 0) {
    const { rows: [has] } = await client.query<{ ok: boolean }>(
      `SELECT to_regclass('public.map_stargates') IS NOT NULL AS ok`);
    if (has?.ok) {
      const { rows: gates } = await client.query<{ a: number; b: number }>(
        `SELECT system_id AS a, destination_system_id AS b FROM map_stargates
          WHERE system_id = ANY($1::int[]) AND destination_system_id = ANY($2::int[])`,
        [[...newByEve.keys()], [...destByEve.keys()]]);
      const gPh: string[] = []; const gVals: unknown[] = [];
      for (const g of gates) {
        const src = newByEve.get(g.a);
        const tgt = destByEve.get(g.b)?.id;
        if (!src || !tgt || src === tgt) continue;
        const key = pairKey(src, tgt);
        if (seenPair.has(key)) continue;
        seenPair.add(key);
        const base = gVals.length;
        gPh.push(`($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6})`);
        gVals.push(crypto.randomUUID(), destId, src, tgt, 'gate', 'large');
      }
      if (gPh.length > 0) {
        await client.query(
          `INSERT INTO map_connections (id, map_id, source_id, target_id, connection_type, size)
           VALUES ${gPh.join(',')}`, gVals);
        addedGates = gPh.length;
        addedConnections += addedGates;
      }
    }
  }

  const srcSysIds  = srcSysRes.rows.map((s) => s.id);
  const destSysIds = [...new Set(idMap.values())];

  // ── Signatures: upsert by sig_id within the destination system ───────
  let addedSignatures = 0, updatedSignatures = 0;
  if (include.signatures && srcSysIds.length > 0) {
    const srcSigs = await client.query<{ systemId: string; sigId: string; sigType: string; name: string; notes: string; whType: string; whLeadsTo: string; ghostType: string }>(
      `SELECT system_id AS "systemId", sig_id AS "sigId", sig_type AS "sigType", name, notes,
              wh_type AS "whType", wh_leads_to AS "whLeadsTo", ghost_type AS "ghostType"
         FROM map_signatures WHERE system_id = ANY($1::uuid[])`, [srcSysIds]);
    const destSigs = await client.query<{ id: string; systemId: string; sigId: string }>(
      `SELECT id, system_id AS "systemId", sig_id AS "sigId"
         FROM map_signatures WHERE system_id = ANY($1::uuid[])`, [destSysIds]);
    const destSigMap = new Map<string, string>(); // `${destSysId}|${sigIdLower}` → dest sig id
    for (const ds of destSigs.rows) {
      const k = ds.sigId.trim().toLowerCase();
      if (k) destSigMap.set(`${ds.systemId}|${k}`, ds.id);
    }
    const sigPh: string[] = []; const sigVals: unknown[] = [];
    // Collisions are collected and flushed as one set-based UPDATE (below)
    // instead of a query per row inside the transaction.
    const sigUp: { id: string; sigType: string; name: string; notes: string; whType: string; whLeadsTo: string; ghostType: string }[] = [];
    for (const sg of srcSigs.rows) {
      const destSysId = idMap.get(sg.systemId);
      if (!destSysId) continue;
      const k = sg.sigId.trim().toLowerCase();
      const existing = k ? destSigMap.get(`${destSysId}|${k}`) : undefined;
      if (existing) {
        sigUp.push({ id: existing, sigType: sg.sigType, name: sg.name, notes: sg.notes, whType: sg.whType, whLeadsTo: sg.whLeadsTo, ghostType: sg.ghostType });
        updatedSignatures++;
      } else {
        const base = sigVals.length;
        sigPh.push(`(${Array.from({ length: 10 }, (_, i) => `$${base + i + 1}`).join(',')})`);
        // from_merge = TRUE → excluded from user stats / admin reporting; the
        // sig was copied in, not scanned. (The update branch above leaves
        // pre-existing dest sigs as-is, so they stay countable.)
        sigVals.push(destSysId, sg.sigId, sg.sigType, sg.name, sg.notes, sg.whType, sg.whLeadsTo, sg.ghostType, userId, true);
        addedSignatures++;
      }
    }
    if (sigUp.length > 0) {
      // One UPDATE for every collision — unnest of per-column arrays (7 params
      // total, no param-cap / no per-row round-trips).
      await client.query(
        `UPDATE map_signatures AS m
            SET sig_type = v.sig_type, name = v.name, notes = v.notes,
                wh_type = v.wh_type, wh_leads_to = v.wh_leads_to,
                ghost_type = v.ghost_type, updated_at = NOW()
           FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
                AS v(id, sig_type, name, notes, wh_type, wh_leads_to, ghost_type)
          WHERE m.id = v.id`,
        [sigUp.map(u => u.id), sigUp.map(u => u.sigType), sigUp.map(u => u.name),
         sigUp.map(u => u.notes), sigUp.map(u => u.whType), sigUp.map(u => u.whLeadsTo),
         sigUp.map(u => u.ghostType)],
      );
    }
    if (sigPh.length > 0) {
      await client.query(
        `INSERT INTO map_signatures (system_id, sig_id, sig_type, name, notes, wh_type, wh_leads_to, ghost_type, created_by_user_id, from_merge)
         VALUES ${sigPh.join(',')}
         ON CONFLICT (system_id, UPPER(sig_id)) WHERE sig_id <> '' DO NOTHING`, sigVals,
      );
    }
  }

  // ── Structures: upsert by eve_id, falling back to name, per system ───
  let addedStructures = 0, updatedStructures = 0;
  if (include.structures && srcSysIds.length > 0) {
    const srcStructs = await client.query<{ systemId: string; name: string; structureType: string; ownerCorp: string; eveId: string | null; notes: string; ownerCorpId: number | null }>(
      `SELECT system_id AS "systemId", name, structure_type AS "structureType", owner_corp AS "ownerCorp",
              eve_id AS "eveId", notes, owner_corp_id AS "ownerCorpId"
         FROM map_structures WHERE system_id = ANY($1::uuid[])`, [srcSysIds]);
    const destStructs = await client.query<{ id: string; systemId: string; name: string; eveId: string | null }>(
      `SELECT id, system_id AS "systemId", name, eve_id AS "eveId"
         FROM map_structures WHERE system_id = ANY($1::uuid[])`, [destSysIds]);
    const byEve  = new Map<string, string>(); // `${destSysId}|${eveId}`     → id
    const byName = new Map<string, string>(); // `${destSysId}|${nameLower}` → id
    for (const d of destStructs.rows) {
      if (d.eveId != null) byEve.set(`${d.systemId}|${d.eveId}`, d.id);
      const nk = (d.name ?? '').trim().toLowerCase();
      if (nk) byName.set(`${d.systemId}|${nk}`, d.id);
    }
    const stPh: string[] = []; const stVals: unknown[] = [];
    const stUp: { id: string; name: string; structureType: string; ownerCorp: string; ownerCorpId: number | null; eveId: string | null; notes: string }[] = [];
    for (const st of srcStructs.rows) {
      const destSysId = idMap.get(st.systemId);
      if (!destSysId) continue;
      let existing = st.eveId != null ? byEve.get(`${destSysId}|${st.eveId}`) : undefined;
      if (!existing) {
        const nk = (st.name ?? '').trim().toLowerCase();
        if (nk) existing = byName.get(`${destSysId}|${nk}`);
      }
      if (existing) {
        stUp.push({ id: existing, name: st.name, structureType: st.structureType, ownerCorp: st.ownerCorp, ownerCorpId: st.ownerCorpId, eveId: st.eveId, notes: st.notes });
        updatedStructures++;
      } else {
        const base = stVals.length;
        stPh.push(`(${Array.from({ length: 8 }, (_, i) => `$${base + i + 1}`).join(',')})`);
        stVals.push(destSysId, st.name, st.structureType, st.ownerCorp, st.eveId, st.notes, userId, st.ownerCorpId);
        addedStructures++;
      }
    }
    if (stUp.length > 0) {
      await client.query(
        `UPDATE map_structures AS m
            SET name = v.name, structure_type = v.structure_type, owner_corp = v.owner_corp,
                owner_corp_id = v.owner_corp_id, eve_id = v.eve_id, notes = v.notes, updated_at = NOW()
           FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::int[], $6::bigint[], $7::text[])
                AS v(id, name, structure_type, owner_corp, owner_corp_id, eve_id, notes)
          WHERE m.id = v.id`,
        [stUp.map(u => u.id), stUp.map(u => u.name), stUp.map(u => u.structureType), stUp.map(u => u.ownerCorp),
         stUp.map(u => u.ownerCorpId), stUp.map(u => u.eveId), stUp.map(u => u.notes)],
      );
    }
    if (stPh.length > 0) {
      await client.query(
        `INSERT INTO map_structures (system_id, name, structure_type, owner_corp, eve_id, notes, created_by_user_id, owner_corp_id)
         VALUES ${stPh.join(',')}`, stVals,
      );
    }
  }

  // ── Apply queued system-note merges (one set-based UPDATE) ────────────
  if (noteMerges.length > 0) {
    await client.query(
      `UPDATE map_systems AS m SET notes = v.notes
         FROM unnest($1::uuid[], $2::text[]) AS v(id, notes)
        WHERE m.id = v.id`,
      [noteMerges.map((nm) => nm.destSysId), noteMerges.map((nm) => nm.notes)],
    );
  }

  // ── Map notes and drawings ─────────────────────────────────────────
  // Moved with the systems; one already on the destination (same kind,
  // words and place) isn't added twice, and the destination's cap holds.
  let addedDrawings = 0;
  if (include.drawings !== false) {
    const { rows: srcNotes } = await client.query<{ kind: string; x: number; y: number; w: number; h: number; text: string; color: string; byId: number | null; createdBy: string | null; createdAt: Date }>(
      `SELECT kind, x, y, w, h, text, color, created_by_user_id AS "byId", created_by AS "createdBy", created_at AS "createdAt"
         FROM map_notes WHERE map_id = $1 ORDER BY created_at`, [sourceId]);
    if (srcNotes.length) {
      const { rows: destNotes } = await client.query<{ kind: string; x: number; y: number; text: string }>(
        `SELECT kind, x, y, text FROM map_notes WHERE map_id = $1`, [destId]);
      const key = (k: string, x: number, y: number, t: string) => `${k}|${Math.round(x)}|${Math.round(y)}|${t}`;
      const have = new Set(destNotes.map((n) => key(n.kind, n.x, n.y, n.text)));
      const room = Math.max(0, MAX_NOTES_PER_MAP - destNotes.length);
      const rows: unknown[][] = [];
      for (const n of srcNotes) {
        if (rows.length >= room) break;
        const p = moveNote(n.x, n.y);
        const k = key(n.kind, p.x, p.y, n.text);
        if (have.has(k)) continue;
        have.add(k);
        // Notes and areas keep their size; an arrow is a direction, so it scales.
        const w = n.kind === 'arrow' ? n.w * noteScale : n.w;
        const h = n.kind === 'arrow' ? n.h * noteScale : n.h;
        rows.push([crypto.randomUUID(), destId, n.kind, Math.round(p.x), Math.round(p.y), Math.round(w), Math.round(h), n.text, n.color, n.byId, n.createdBy, n.createdBy, n.createdAt]);
      }
      // From a map on this server (a merge-file source is an import, so its
      // drawings already name the importer), so who added them stands.
      addedDrawings = await insertBackupBatch(client, 'map_notes',
        ['id', 'map_id', 'kind', 'x', 'y', 'w', 'h', 'text', 'color', 'created_by_user_id', 'created_by', 'updated_by', 'created_at'], rows);
    }
  }

  return {
    added:   { systems: addedSystems, connections: addedConnections, gates: addedGates, signatures: addedSignatures, structures: addedStructures, drawings: addedDrawings },
    updated: { signatures: updatedSignatures, structures: updatedStructures, systemNotes: noteMerges.length },
  };
}

// POST /api/maps/:mapId/merge  — fold a source map's contents into this
// (destination) map. Destination is the source of truth: matched systems keep
// their fields; only missing systems / links, and (per include flags) sigs,
// structures, and notes are added or merged. Single transaction. Corp maps on
// either side produce an admin audit row. See map_merge_feature.md.
mapsRouter.post('/:mapId/merge', async (req, res) => {
  const destId = req.params.mapId;
  const body   = req.body as {
    sourceId?: string;
    include?:  { signatures?: boolean; structures?: boolean; notes?: boolean; drawings?: boolean };
  };
  const sourceId = typeof body.sourceId === 'string' ? body.sourceId : '';
  // Filters default ON — the modal always sends explicit booleans, but a
  // missing flag should include rather than silently drop data.
  const include = {
    signatures: body.include?.signatures !== false,
    structures: body.include?.structures !== false,
    notes:      body.include?.notes      !== false,
    drawings:   body.include?.drawings   !== false,
  };

  if (!sourceId)               { res.status(400).json({ error: 'sourceId is required' }); return; }
  if (sourceId === destId)     { res.status(400).json({ error: 'Source and destination must be different maps' }); return; }
  if (!UUID_RE.test(sourceId)) { res.status(404).json({ error: 'Source map not found' }); return; }

  // Destination needs full write (role + lock). Source needs read access.
  const destAccess = await requireMapWrite(res, destId, req);
  if (!destAccess) return;
  const srcAccess = await getMapAccess(sourceId, req);
  if (!srcAccess) { res.status(404).json({ error: 'Source map not found' }); return; }

  // Names + owners (+ merge opt-in flags) for both maps in one round-trip —
  // for the corp source/destination gates and the audit entries.
  const metaRes = await db.query<{
    id: string; name: string; user_id: number; owner_char: number;
    corp_id: number | null; allow_as_merge_source: boolean; allow_as_merge_destination: boolean;
  }>(
    `SELECT m.id, m.name, m.user_id, u.character_id AS owner_char,
            m.corp_id, m.allow_as_merge_source, m.allow_as_merge_destination
       FROM maps m JOIN users u ON u.id = m.user_id
      WHERE m.id = ANY($1::uuid[])`,
    [[sourceId, destId]],
  );
  const srcMeta  = metaRes.rows.find((r) => r.id === sourceId);
  const destMeta = metaRes.rows.find((r) => r.id === destId);
  if (!srcMeta || !destMeta) { res.status(404).json({ error: 'Map not found' }); return; }

  // A corp map may only be a merge *source* when explicitly enabled.
  if (srcMeta.corp_id !== null && !srcMeta.allow_as_merge_source) {
    res.status(403).json({ error: 'This corp map is not enabled as a merge source' });
    return;
  }
  // …and only a merge *destination* when explicitly enabled.
  if (destMeta.corp_id !== null && !destMeta.allow_as_merge_destination) {
    res.status(403).json({ error: 'This corp map is not enabled as a merge destination' });
    return;
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const result = await mergeMapContents(client, {
      sourceId, destId, sourceName: srcMeta.name, include, userId: req.session.userId!,
    });

    // ── Audit: one row per corp map involved (inside the transaction) ────
    if (srcMeta.corp_id !== null) {
      await audit(req, srcMeta.user_id, srcMeta.owner_char, 'corp_map_merge_source', srcMeta.name, destMeta.name, client);
    }
    if (destMeta.corp_id !== null) {
      await audit(req, destMeta.user_id, destMeta.owner_char, 'corp_map_merge_destination', srcMeta.name, destMeta.name, client);
    }

    await client.query(`UPDATE maps SET updated_at = NOW() WHERE id = $1`, [destId]);
    await client.query('COMMIT');

    // A merge touches many rows — tell other viewers of the destination to
    // re-fetch rather than streaming hundreds of deltas. The initiator already
    // reloads in the merge modal, so it's echo-suppressed.
    publishToMap(destId, { type: 'map.resync', actor: req.get('x-client-id') ?? null });
    recordMapAudit(req, destId, {
      action: 'map.merge', targetId: sourceId, subject: srcMeta.name,
      details: { values: { ...result.added } },
    });

    res.json(result);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err instanceof ImportError) { res.status(err.status).json({ error: err.message }); return; }
    log.error('map merge failed:', err);
    throw err;
  } finally {
    client.release();
  }
});

// POST /api/maps/:mapId/merge-file { format, file, include } -- merge a file
// straight into this map: the same as importing it and merging that map in,
// in one step. The imported map only exists inside this transaction -- filled,
// merged from and deleted before COMMIT -- so no one else ever sees it and it
// doesn't count against a map cap. Same rights as merging another map in.
// Reads its own body, like /import (a nexum backup can pass 2 MB).
const MERGE_FILE_FORMATS: Record<string, (raw: unknown) => Promise<ImportPlan>> = {
  nexum: prepareNexumImport,
  wanderer: prepareWandererImport,
  pathfinder: preparePathfinderImport,
  tripwire: prepareTripwireImport,
};

mapsRouter.post('/:mapId/merge-file', importBodyParser, async (req, res) => {
  const destId = req.params.mapId;
  if (!UUID_RE.test(destId)) { res.status(404).json({ error: 'Map not found' }); return; }
  const body = req.body as {
    format?: unknown; file?: unknown;
    include?: { signatures?: boolean; structures?: boolean; notes?: boolean; drawings?: boolean };
  };
  const prepare = typeof body.format === 'string' && Object.hasOwn(MERGE_FILE_FORMATS, body.format)
    ? MERGE_FILE_FORMATS[body.format] : null;
  if (!prepare) { res.status(400).json({ error: 'Unknown file format' }); return; }
  const include = {
    signatures: body.include?.signatures !== false,
    structures: body.include?.structures !== false,
    notes:      body.include?.notes      !== false,
    drawings:   body.include?.drawings   !== false,
  };

  const destAccess = await requireMapWrite(res, destId, req);
  if (!destAccess) return;
  const { rows: [dest] } = await db.query<{
    name: string; user_id: number; owner_char: number; corp_id: number | null; allow_as_merge_destination: boolean;
  }>(
    `SELECT m.name, m.user_id, u.character_id AS owner_char, m.corp_id, m.allow_as_merge_destination
       FROM maps m JOIN users u ON u.id = m.user_id WHERE m.id = $1`,
    [destId],
  );
  if (!dest) { res.status(404).json({ error: 'Map not found' }); return; }
  // As for a merge: a corp map only takes one when it's enabled for it.
  if (dest.corp_id !== null && !dest.allow_as_merge_destination) {
    res.status(403).json({ error: 'This corp map is not enabled as a merge destination' });
    return;
  }

  let plan: ImportPlan;
  try {
    plan = await prepare(body.file);
  } catch (err) {
    if (err instanceof ImportError) { res.status(err.status).json({ error: err.message }); return; }
    throw err;
  }
  const ownerId = await resolveOwnerId(req);
  const userId = req.session.userId!;

  const client = await db.connect();
  let result: Awaited<ReturnType<typeof mergeMapContents>>;
  try {
    await client.query('BEGIN');
    const { rows: [tmp] } = await client.query<{ id: string }>(
      `INSERT INTO maps (user_id, owner_id, name) VALUES ($1, $2, $3) RETURNING id`,
      [userId, ownerId, plan.name],
    );
    await plan.fill(client, tmp.id, userId);
    // A file that read as nothing (the wrong format for it, say) is an error,
    // not a merge that quietly adds nothing.
    const { rows: [n] } = await client.query<{ c: number }>(
      `SELECT count(*)::int AS c FROM map_systems WHERE map_id = $1`, [tmp.id]);
    if (!n?.c) throw new ImportError(400, 'No systems found in that file.');
    result = await mergeMapContents(client, { sourceId: tmp.id, destId, sourceName: plan.name, include, userId });
    await client.query(`DELETE FROM maps WHERE id = $1`, [tmp.id]);
    if (dest.corp_id !== null) {
      await audit(req, dest.user_id, dest.owner_char, 'corp_map_merge_destination', plan.name, dest.name, client);
    }
    await client.query(`UPDATE maps SET updated_at = NOW() WHERE id = $1`, [destId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    if (err instanceof ImportError) { res.status(err.status).json({ error: err.message }); return; }
    log.error('map merge-file failed:', err);
    throw err;
  } finally {
    client.release();
  }

  publishToMap(destId, { type: 'map.resync', actor: req.get('x-client-id') ?? null });
  recordMapAudit(req, destId, {
    action: 'map.merge', subject: plan.name, details: { values: { ...result.added } },
  });
  res.json(result);
});

// GET /api/maps/:mapId  — full map (systems + connections)
mapsRouter.get('/:mapId', async (req, res) => {
  const { mapId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }

  // Full map (meta + systems + connections). Loader is shared with /api/v1.
  const full = await loadFullMap(mapId);
  if (!full) { res.status(404).json({ error: 'Map not found' }); return; }
  // Surface the caller's access so the client can hide edit UI it would 403 on.
  // Authoritative check still happens per-write server-side; this is UX only.
  // shareCanWrite is only meaningful for accessKind 'shared'.
  // The public link is for those who can manage sharing: a view-only
  // recipient or a plain member could otherwise keep the link after their
  // own access is taken away.
  const out: Record<string, unknown> = { ...full, accessKind: access.accessKind, shareCanWrite: access.shareCanWrite ?? null };
  if (!canManageMap(access, req)) {
    delete out.shareToken; delete out.shareExpiresAt;
  }
  res.json(out);
});

// GET /api/maps/:mapId/events — SSE stream of live edits for this map. Scoped
// per map and access-checked, so a client only ever receives events for a map
// it's allowed to see. See realtime_sync_feature.md.
mapsRouter.get('/:mapId/events', async (req, res) => {
  const { mapId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  // Shared with the API-key stream at /api/v1/maps/:id/events.
  streamMapEvents(req, res, mapId, req.session.userId);
});

// GET /api/maps/:mapId/kills/backfill — recent high-value kills in the map's
// systems, to seed the kill-log panel on open. Served from the in-memory buffer
// the live feed fills (services/killBuffer) — no zKillboard REST calls, so it's
// instant and scales to any map size. Access-checked. Returns KillRow[]
// newest-first. (After a restart the feed replays the last few hours from
// R2Z2, so the log refills within minutes.)
mapsRouter.get('/:mapId/kills/backfill', async (req, res) => {
  const { mapId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }

  const { rows } = await db.query<{ eveSystemId: number }>(
    `SELECT DISTINCT eve_system_id AS "eveSystemId"
       FROM map_systems WHERE map_id = $1 AND eve_system_id IS NOT NULL`,
    [mapId],
  );
  const systemIds = new Set(rows.map((r) => r.eveSystemId));
  if (!systemIds.size) { res.json([]); return; }

  // The buffer holds every kill; the kill log shows the notable ones.
  const buffered = recentKillsForSystems(systemIds, 200, config.killFeed.minValueIsk);
  const kills = await Promise.all(buffered.map(buildKillRow));
  res.json(kills);
});

// GET /api/maps/:mapId/kills?window=1h|24h|7d — every kill in the map's
// systems in the window, newest first (up to 200), with the system each was
// in, for the killboard's whole-map view. Served from the live feed's week of
// stored kills, so one query covers a map of any size -- no zKillboard request
// per system. Access-checked.
mapsRouter.get('/:mapId/kills', async (req, res) => {
  const { mapId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  const { rows } = await db.query<{ eveSystemId: number }>(
    `SELECT DISTINCT eve_system_id AS "eveSystemId"
       FROM map_systems WHERE map_id = $1 AND eve_system_id IS NOT NULL`,
    [mapId],
  );
  const secs = windowSeconds(req.query.window);
  res.json(await storedKills(rows.map((r) => r.eveSystemId), Date.now() - secs * 1000, 200, { systemNames: true }));
});

// DELETE /api/maps/:mapId/presence — drop this viewer from the roster now.
// Sent when someone turns on "hide my presence": the heartbeat stopping would
// clear them eventually, but the 60 s TTL means up to a minute still visible
// after asking not to be. Identity is the session's, so this can only ever
// remove yourself.
mapsRouter.delete('/:mapId/presence', async (req, res) => {
  const { mapId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  const characterId = req.session.characterId;
  if (!characterId) { res.status(401).json({ error: 'No character on session' }); return; }
  removePresence(mapId, characterId);
  res.json({ ok: true });
});

// POST /api/maps/:mapId/presence — a viewer reports its current location.
// Identity comes from the session (never trusted from the body). Viewing access
// is enough (even readonly corp members show presence). See presence_feature.md.
mapsRouter.post('/:mapId/presence', async (req, res) => {
  const { mapId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  const characterId   = req.session.characterId;
  const characterName = req.session.characterName;
  if (!characterId || !characterName) { res.status(401).json({ error: 'No character on session' }); return; }

  const body = req.body as { eveSystemId?: unknown; shipTypeId?: unknown; presentSystemIds?: unknown };
  reportPresence(mapId, {
    characterId,
    characterName,
    eveSystemId: typeof body.eveSystemId === 'number' ? body.eveSystemId : null,
    shipTypeId:  typeof body.shipTypeId  === 'number' ? body.shipTypeId  : null,
  }, req.get('x-client-id') ?? null);

  // A character physically in a mapped system keeps it "active" so it never
  // shows as stale while occupied — independent of whether any sigs/anoms are
  // touched, and independent of which character is the active viewer. The client
  // sends presentSystemIds = every system one of the account's *online*
  // characters is in right now (active viewer + any online alt), so a tracked
  // alt — or an alt flying a different route — revives its own system too. Older
  // clients send only eveSystemId; fold it in for back-compat.
  // Throttled at the column: the UPDATE only matches (and only then broadcasts)
  // systems whose activity is already older than a few minutes, so the 25 s
  // heartbeat doesn't write/broadcast every tick. Fire-and-forget — never block
  // the presence ack.
  const presentIds = new Set<number>();
  if (Array.isArray(body.presentSystemIds)) {
    for (const id of body.presentSystemIds) if (typeof id === 'number') presentIds.add(id);
  }
  if (typeof body.eveSystemId === 'number') presentIds.add(body.eveSystemId);
  if (presentIds.size) {
    db.query(
      `UPDATE map_systems SET last_activity_at = NOW()
         WHERE map_id = $1 AND eve_system_id = ANY($2::int[])
           AND last_activity_at < NOW() - INTERVAL '5 minutes'
       RETURNING id, last_activity_at`,
      [mapId, [...presentIds]],
    ).then((r) => {
      for (const row of r.rows as Array<{ id: string; last_activity_at: Date }>) {
        publishToMap(mapId, {
          type: 'system.update',
          actor: null,
          id: row.id,
          updates: { lastActivityAt: new Date(row.last_activity_at).toISOString() },
        });
      }
    }).catch(() => { /* best-effort: a failed activity bump must not break presence */ });
  }

  res.status(204).end();
});

const PLACEMENT_PATTERNS = new Set(['', 'clockwise', 'flower']);
const PLACEMENT_DIRECTIONS = new Set(['east', 'south', 'west', 'north']);

// PATCH /api/maps/:mapId  — rename (corp/owner only), lock (admin only), or
// toggle merge-source eligibility (corp maps, full/admin only)
mapsRouter.patch('/:mapId', async (req, res) => {
  const { mapId } = req.params;
  const { name, locked, allowAsMergeSource, allowAsMergeDestination, lazyRemoveWormholes, collapseGraceHours, bookmarkFormat, siteBookmarkFormat, skipKspace, crossMapSync, chainNumbering, autoRedraw, placementPattern, placementDirection, theme, gateExpiry, sigMaxAgeDays } = req.body as {
    name?: string; locked?: boolean; allowAsMergeSource?: boolean; allowAsMergeDestination?: boolean;
    lazyRemoveWormholes?: boolean; collapseGraceHours?: number; bookmarkFormat?: string | null; siteBookmarkFormat?: string | null; skipKspace?: boolean;
    crossMapSync?: boolean; chainNumbering?: boolean; autoRedraw?: boolean; placementPattern?: string; placementDirection?: string;
    theme?: unknown; gateExpiry?: unknown; sigMaxAgeDays?: unknown;
  };

  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;

  const sets: string[] = ['updated_at = NOW()'];
  const vals: unknown[] = [];
  // Captured (validated) collapse-grace value, for the live-sync broadcast below.
  let normalizedGrace: number | undefined;

  // Merge opt-in flags are corp-map sharing policy: only meaningful on a corp
  // map, and gated above ordinary edit access to full/admin.
  if (allowAsMergeSource !== undefined || allowAsMergeDestination !== undefined) {
    if (access.corpId === null) {
      res.status(400).json({ error: 'Only corp maps can be flagged as a merge source/destination' }); return;
    }
    const role = req.session.role ?? 'readonly';
    if (role !== 'full' && !isAdmin(role)) {
      res.status(403).json({ error: 'Full-edit or admin role required' }); return;
    }
    if (allowAsMergeSource !== undefined) {
      sets.push(`allow_as_merge_source = $${vals.length + 1}`); vals.push(allowAsMergeSource === true);
    }
    if (allowAsMergeDestination !== undefined) {
      sets.push(`allow_as_merge_destination = $${vals.length + 1}`); vals.push(allowAsMergeDestination === true);
    }
  }

  if (name !== undefined) {
    // Shared recipients have edit access but not rename — the title is
    // an identity-level property only the map's true owner / corp should
    // change. Without this guard a shared user could quietly rename
    // someone else's map from their map list.
    if (access.accessKind === 'shared') {
      res.status(403).json({ error: 'Only the owner can rename this map' }); return;
    }
    // Renaming an alliance map is a management action reserved for alliance
    // admins — checked on the map's alliance scope, not accessKind, so a former
    // alliance admin who created it (and now resolves as 'owner') can't rename
    // it after being demoted. Matches the delete gate.
    if (access.allianceId !== null && !isAllianceAdmin(req.session.role ?? 'readonly')) {
      res.status(403).json({ error: 'Only an alliance admin can rename this map' }); return;
    }
    const trimmed = String(name).slice(0, MAX_MAP_NAME_LEN);
    if (!trimmed) { res.status(400).json({ error: 'name cannot be empty' }); return; }
    sets.push(`name = $${vals.length + 1}`); vals.push(trimmed);
  }
  if (locked !== undefined) {
    // Alliance maps lock with the alliance admin role; corp/personal maps with
    // an ordinary admin. Alliance-map management never falls to a corp admin.
    const role = req.session.role ?? 'readonly';
    const allianceScoped = access.allianceId !== null;
    if (allianceScoped ? !isAllianceAdmin(role) : !isAdmin(role)) {
      res.status(403).json({ error: allianceScoped ? 'Alliance admin access required' : 'Admin access required' }); return;
    }
    sets.push(`locked = $${vals.length + 1}`); vals.push(locked);
  }
  // Map-level "Don't track K-space" policy — corp/alliance maps only, and gated
  // to owner/admins exactly like the lock: alliance maps need the alliance admin
  // role, corp maps an ordinary admin. Overrides each member's personal
  // nexum.tracking.skipKspace while they are on this map.
  if (skipKspace !== undefined) {
    if (access.corpId === null && access.allianceId === null) {
      res.status(400).json({ error: 'Only corp/alliance maps have a K-space tracking policy' }); return;
    }
    const role = req.session.role ?? 'readonly';
    const allianceScoped = access.allianceId !== null;
    if (allianceScoped ? !isAllianceAdmin(role) : !isAdmin(role)) {
      res.status(403).json({ error: allianceScoped ? 'Alliance admin access required' : 'Admin access required' }); return;
    }
    sets.push(`skip_kspace = $${vals.length + 1}`); vals.push(skipKspace === true);
  }
  // Cross-map sync opt-in -- corp/alliance maps only, gated like the K-space
  // policy above. Personal maps sync on the owner's own nexum.crossMapSync
  // setting instead (see services/crossMapSync.ts).
  if (crossMapSync !== undefined) {
    if (access.corpId === null && access.allianceId === null) {
      res.status(400).json({ error: 'Only corp/alliance maps have a cross-map sync setting' }); return;
    }
    const role = req.session.role ?? 'readonly';
    const allianceScoped = access.allianceId !== null;
    if (allianceScoped ? !isAllianceAdmin(role) : !isAdmin(role)) {
      res.status(403).json({ error: allianceScoped ? 'Alliance admin access required' : 'Admin access required' }); return;
    }
    sets.push(`cross_map_sync = $${vals.length + 1}`); vals.push(crossMapSync === true);
  }
  // Lazy WH-removal opt-in: a plain per-map behaviour toggle any editor can set
  // (no corp/admin gate). The sweep itself runs server-side on this cadence.
  if (lazyRemoveWormholes !== undefined) {
    sets.push(`lazy_remove_wormholes = $${vals.length + 1}`); vals.push(lazyRemoveWormholes === true);
  }
  // The map's own layout (overriding each pilot's), its direction, and
  // auto-redraw: plain layout settings any editor can change, like moving
  // systems by hand.
  if (placementPattern !== undefined) {
    if (!PLACEMENT_PATTERNS.has(placementPattern)) {
      res.status(400).json({ error: "placementPattern must be '', clockwise or flower" }); return;
    }
    sets.push(`placement_pattern = $${vals.length + 1}`); vals.push(placementPattern);
  }
  if (placementDirection !== undefined) {
    if (!PLACEMENT_DIRECTIONS.has(placementDirection)) {
      res.status(400).json({ error: 'placementDirection must be east, south, west or north' }); return;
    }
    sets.push(`placement_direction = $${vals.length + 1}`); vals.push(placementDirection);
  }
  if (autoRedraw !== undefined) {
    sets.push(`auto_redraw = $${vals.length + 1}`); vals.push(autoRedraw === true);
  }
  // Per-map collapse grace (hours) — how long an expired hole waits before the
  // sweep severs it and drops its sigs. Another plain per-map behaviour setting;
  // clamp to a sane 0–24h so a bad value can't wedge the sweep.
  if (collapseGraceHours !== undefined) {
    const n = Number(collapseGraceHours);
    if (!Number.isFinite(n) || n < 0 || n > 24) {
      res.status(400).json({ error: 'collapseGraceHours must be a number between 0 and 24' }); return;
    }
    sets.push(`collapse_grace_hours = $${vals.length + 1}`); vals.push(n);
    normalizedGrace = n;
  }

  // Per-map bookmark-name format: a shared policy that overrides every member's
  // personal format, so it's owner/admin-gated exactly like the K-space policy /
  // rename — shared recipients never; corp maps need an admin; alliance maps an
  // alliance admin; a personal map's owner is fine. An empty/whitespace/null
  // value clears the override so users fall back to their own global format.
  // Stored trimmed and length-capped.
  let normalizedBookmarkFmt: string | null | undefined;
  let normalizedSiteBookmarkFmt: string | null | undefined;
  // Wormhole and site bookmark formats share the same owner/admin gate; check
  // it once, then apply whichever field(s) were sent.
  // Chain numbers go into everyone's bookmarks, like the shared formats, so
  // the same people may switch them on and off.
  // The map's colour theme is what everyone on it sees, so the same people
  // as the shared formats may set it. null takes it off.
  let normalizedTheme: { name: string; seeds: OrgThemeSeeds } | null | undefined;
  // Gate links far from home expiring takes things off everyone's map, so the
  // same people decide it. null turns it off.
  let normalizedGateExpiry: { jumps: number; hours: number } | null | undefined;
  // Removing signatures nobody has seen for N days, likewise.
  let normalizedSigMaxAge: number | null | undefined;
  if (bookmarkFormat !== undefined || siteBookmarkFormat !== undefined || chainNumbering !== undefined || theme !== undefined || gateExpiry !== undefined || sigMaxAgeDays !== undefined) {
    const role = req.session.role ?? 'readonly';
    if (access.accessKind === 'shared') {
      res.status(403).json({ error: 'Only the map owner can change the shared bookmark format' }); return;
    }
    if (access.corpId !== null || access.allianceId !== null) {
      const allianceScoped = access.allianceId !== null;
      // 'full' control (and up) may manage the shared bookmark formats, alongside
      // the corp/alliance admin tiers.
      const allowed = role === 'full' || (allianceScoped ? isAllianceAdmin(role) : isAdmin(role));
      if (!allowed) {
        res.status(403).json({ error: allianceScoped ? 'Full or alliance-admin access required' : 'Full or admin access required' }); return;
      }
    }
    if (bookmarkFormat !== undefined) {
      const trimmed = typeof bookmarkFormat === 'string' ? bookmarkFormat.trim().slice(0, MAX_BOOKMARK_FMT_LEN) : '';
      normalizedBookmarkFmt = trimmed === '' ? null : trimmed;
      sets.push(`bookmark_format = $${vals.length + 1}`); vals.push(normalizedBookmarkFmt);
    }
    if (siteBookmarkFormat !== undefined) {
      const trimmed = typeof siteBookmarkFormat === 'string' ? siteBookmarkFormat.trim().slice(0, MAX_BOOKMARK_FMT_LEN) : '';
      normalizedSiteBookmarkFmt = trimmed === '' ? null : trimmed;
      sets.push(`site_bookmark_format = $${vals.length + 1}`); vals.push(normalizedSiteBookmarkFmt);
    }
    if (chainNumbering !== undefined) {
      sets.push(`chain_numbering = $${vals.length + 1}`); vals.push(chainNumbering === true);
    }
    if (theme !== undefined) {
      normalizedTheme = theme === null ? null : parseOrgTheme(theme);
      if (normalizedTheme === null && theme !== null) {
        res.status(400).json({ error: 'theme must be null or { name, seeds: four #rrggbb colours }' }); return;
      }
      sets.push(`theme = $${vals.length + 1}`); vals.push(normalizedTheme === null ? null : JSON.stringify(normalizedTheme));
    }
    if (gateExpiry !== undefined) {
      if (gateExpiry === null) normalizedGateExpiry = null;
      else {
        const g = gateExpiry as { jumps?: unknown; hours?: unknown };
        const jumps = Number(g?.jumps), hours = Number(g?.hours);
        if (!Number.isInteger(jumps) || jumps < 1 || jumps > 50 || !Number.isFinite(hours) || hours < 1 || hours > 168) {
          res.status(400).json({ error: 'gateExpiry must be null or { jumps: 1-50, hours: 1-168 }' }); return;
        }
        normalizedGateExpiry = { jumps, hours };
      }
      sets.push(`gate_expire_jumps = $${vals.length + 1}`); vals.push(normalizedGateExpiry?.jumps ?? null);
      sets.push(`gate_expire_hours = $${vals.length + 1}`); vals.push(normalizedGateExpiry?.hours ?? null);
    }
    if (sigMaxAgeDays !== undefined) {
      const n = sigMaxAgeDays === null ? null : Number(sigMaxAgeDays);
      if (n !== null && (!Number.isInteger(n) || n < 1 || n > SIG_MAX_AGE_DAYS_MAX)) {
        res.status(400).json({ error: `sigMaxAgeDays must be null or a whole number of days, 1-${SIG_MAX_AGE_DAYS_MAX}` }); return;
      }
      normalizedSigMaxAge = n;
      sets.push(`sig_max_age_days = $${vals.length + 1}`); vals.push(n);
    }
  }

  if (sets.length === 1) { res.status(400).json({ error: 'Nothing to update' }); return; }

  await db.query(`UPDATE maps SET ${sets.join(', ')} WHERE id = $${vals.length + 1}`, [...vals, mapId]);
  // Live-sync every map-level setting to the other viewers (and the same user's
  // other tabs). All of these are per-map state that must stay consistent
  // without a reload; the originating client suppresses its own echo by actor.
  if (sets.length > 1) {
    publishToMap(mapId, {
      type: 'map.meta',
      actor: req.get('x-client-id') ?? null,
      ...(name !== undefined ? { name: String(name).slice(0, MAX_MAP_NAME_LEN) } : {}),
      ...(locked !== undefined ? { locked } : {}),
      ...(allowAsMergeSource !== undefined ? { allowAsMergeSource: allowAsMergeSource === true } : {}),
      ...(allowAsMergeDestination !== undefined ? { allowAsMergeDestination: allowAsMergeDestination === true } : {}),
      ...(skipKspace !== undefined ? { skipKspace: skipKspace === true } : {}),
      ...(crossMapSync !== undefined ? { crossMapSync: crossMapSync === true } : {}),
      ...(lazyRemoveWormholes !== undefined ? { lazyRemoveWormholes: lazyRemoveWormholes === true } : {}),
      ...(normalizedGrace !== undefined ? { collapseGraceHours: normalizedGrace } : {}),
      ...(normalizedBookmarkFmt !== undefined ? { bookmarkFormat: normalizedBookmarkFmt } : {}),
      ...(normalizedSiteBookmarkFmt !== undefined ? { siteBookmarkFormat: normalizedSiteBookmarkFmt } : {}),
      ...(chainNumbering !== undefined ? { chainNumbering: chainNumbering === true } : {}),
      ...(normalizedTheme !== undefined ? { theme: normalizedTheme } : {}),
      ...(normalizedGateExpiry !== undefined ? { gateExpiry: normalizedGateExpiry } : {}),
      ...(normalizedSigMaxAge !== undefined ? { sigMaxAgeDays: normalizedSigMaxAge } : {}),
      ...(autoRedraw !== undefined ? { autoRedraw: autoRedraw === true } : {}),
      ...(placementPattern !== undefined ? { placementPattern } : {}),
      ...(placementDirection !== undefined ? { placementDirection } : {}),
    });
    const settings = {
      name, locked, allowAsMergeSource, allowAsMergeDestination, lazyRemoveWormholes,
      collapseGraceHours: normalizedGrace, bookmarkFormat: normalizedBookmarkFmt,
      siteBookmarkFormat: normalizedSiteBookmarkFmt, skipKspace, crossMapSync,
      chainNumbering: chainNumbering === undefined ? undefined : chainNumbering === true,
      autoRedraw: autoRedraw === undefined ? undefined : autoRedraw === true,
      placementPattern, placementDirection, theme: normalizedTheme, gateExpiry: normalizedGateExpiry,
      sigMaxAgeDays: normalizedSigMaxAge,
    };
    const values = Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined));
    recordMapAudit(req, mapId, { action: 'map.update', targetId: mapId, details: { fields: Object.keys(values), values } });
  }
  res.json({ ok: true });
});

// DELETE /api/maps/:mapId — owner can delete personal maps; admin can delete any
mapsRouter.delete('/:mapId', async (req, res) => {
  const { mapId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }

  // The same rule as sharing (manageRefusal): the owner of a personal map, an
  // admin of the map's own corp or alliance; never a share recipient.
  const refusal = manageRefusal(access, req, 'delete');
  if (refusal) { res.status(403).json({ error: refusal }); return; }

  await db.query(`DELETE FROM maps WHERE id = $1`, [mapId]);
  res.json({ ok: true });
});

// ── Systems ───────────────────────────────────────────────────────────────────

mapsRouter.post('/:mapId/systems', async (req, res) => {
  const { mapId } = req.params;
  const access = await requireMapWrite(res, mapId, req, true);
  if (!access) return;

  const { id, eveSystemId, name, systemClass, effect, statics, regionName, npcType, position, status, isHome, locked, notes } = req.body;

  const resolvedEveId = await resolveEveSystemId(eveSystemId, name);

  // A contributor may only add the system they are actually sitting in — that
  // is what "added by tracking" means, checked against the location poll rather
  // than trusted from the request. A right-click "add system" or "add adjacent"
  // names somewhere they aren't, so it lands here and is refused.
  if (access.accessKind !== 'owner' && !canEditTopology(authUser(req).role)) {
    if (resolvedEveId == null || !(await contributorIsAtSystem(req, resolvedEveId))) {
      res.status(403).json({
        error: 'topology_forbidden',
        message: 'Your role can only add the system you are currently in.',
      });
      return;
    }
  }

  // Class / effect / statics are CCP's, not the caller's: when the system
  // resolves to a real one the SDE row wins. Unresolved systems (custom nodes,
  // unmapped-wormhole placeholders) keep what was sent — there's nothing to
  // defer to, and those are exactly the ones that need to stay editable.
  const facts = await sdeSystemFacts(resolvedEveId);
  const finalClass   = facts?.systemClass ?? systemClass;
  const finalEffect  = facts ? facts.effect  : (effect ?? 'none');
  const finalStatics = facts ? facts.statics : (statics ?? []);

  try {
    await db.query(
      `INSERT INTO map_systems
         (id, map_id, eve_system_id, name, system_class, effect, statics, region_name, npc_type,
          position_x, position_y, status, is_home, locked, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (id) DO NOTHING`,
      [id, mapId, resolvedEveId, name, finalClass, finalEffect,
       finalStatics, regionName ?? null, npcType ?? null,
       position?.x ?? 0, position?.y ?? 0,
       status ?? 'unknown', isHome ?? false, locked ?? false, notes ?? ''],
    );
  } catch (err) {
    // Unique-constraint violation on (map_id, eve_system_id) — caller is
    // trying to add a system that's already on the map. Return the
    // canonical id so the client can swap its local placeholder for the
    // real node instead of producing a duplicate.
    if ((err as { code?: string }).code === '23505' && resolvedEveId != null) {
      const { rows } = await db.query<{ id: string }>(
        `SELECT id FROM map_systems WHERE map_id = $1 AND eve_system_id = $2`,
        [mapId, resolvedEveId],
      );
      res.status(409).json({ error: 'System already on map', existingId: rows[0]?.id });
      return;
    }
    throw err;
  }
  db.query(
    `INSERT INTO user_events (user_id, event_type, map_id) VALUES ($1, 'system_add', $2)`,
    [req.session.userId, mapId],
  ).catch(console.error);
  await touchMap(mapId);

  // Re-read the canonical row so BOTH the live-sync payload and the response
  // match a fresh map load exactly (resolved eve id, SDE security, etc.).
  // Returning it lets the originating client backfill server-derived fields
  // (e.g. security) onto its optimistic node — it's echo-suppressed from the
  // broadcast below, so without this its node would lack sec status until a
  // full reload.
  let system: ({ position: { x: number; y: number } } & Record<string, unknown>) | null = null;
  try {
    const { rows } = await db.query(
      `SELECT id, eve_system_id AS "eveSystemId", name, system_class AS "systemClass", effect, statics,
              region_name AS "regionName", npc_type AS "npcType", position_x AS x, position_y AS y,
              status, intel, is_home AS "isHome", locked, notes,
              labels, custom_labels AS "customLabels", tag, alias,
              (SELECT ss.security::float8 FROM solar_systems ss WHERE ss.id = map_systems.eve_system_id) AS "security",
              last_activity_at AS "lastActivityAt"
         FROM map_systems WHERE id = $1 AND map_id = $2`,
      [id, mapId],
    );
    const r = rows[0] as ({ x: number; y: number } & Record<string, unknown>) | undefined;
    if (r) {
      const { x, y, ...rest } = r;
      system = { ...rest, position: { x, y } };
      // Push to other viewers of this map (live sync). actor = originating
      // client → echo-suppressed.
      publishToMap(mapId, { type: 'system.add', actor: req.get('x-client-id') ?? null, system });
      recordMapAudit(req, mapId, { action: 'system.add', targetId: id, subject: systemLabel({ name: r.name as string, alias: r.alias as string | null }) });
    }
  } catch (err) {
    console.error(err);
  }

  res.status(201).json({ ok: true, system });
});

// POST /api/maps/:mapId/systems/:systemId/chain-number { fromSystemId, settle? } --
// the pilot's client, on a wormhole jump from fromSystemId into this system:
// give it a chain number if the map numbers chains and it has none
// (services/chainNumber.ts). When fromSystemId has reserved holes the answer
// can be { deferred: true }: the client asks again with settle once it knows
// which signature was jumped. Answers the system's number either way. Content
// level, like logging the jump: anyone who can edit signatures may jump.
mapsRouter.post('/:mapId/systems/:systemId/chain-number', async (req, res) => {
  const { mapId, systemId } = req.params;
  const fromId = (req.body as { fromSystemId?: unknown }).fromSystemId;
  const settle = (req.body as { settle?: unknown }).settle === true;
  if (!UUID_RE.test(mapId) || !UUID_RE.test(systemId) || typeof fromId !== 'string' || !UUID_RE.test(fromId)) {
    res.status(400).json({ error: 'invalid ids' }); return;
  }
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  // Only along a link the map has: a number says how you get there.
  const { rowCount } = await db.query(
    `SELECT 1 FROM map_connections WHERE map_id = $1
        AND ((source_id = $2 AND target_id = $3) OR (source_id = $3 AND target_id = $2))`, [mapId, fromId, systemId]);
  if (!rowCount) { res.status(400).json({ error: 'Those systems are not linked' }); return; }

  const before = await db.query<{ label: string | null }>(
    `SELECT chain_label AS label FROM map_systems WHERE id = $1 AND map_id = $2`, [systemId, mapId]);
  const { label: chainLabel, deferred } = await assignChainNumber(mapId, fromId, systemId, settle);
  if (chainLabel && chainLabel !== before.rows[0]?.label) {
    publishToMap(mapId, { type: 'system.update', actor: null, id: systemId, updates: { chainLabel } });
  }
  res.json({ chainLabel, deferred });
});

// POST /api/maps/:mapId/systems/:systemId/chain-numbers { sigIds } -- reserve
// chain numbers on this system's wormhole signatures before anyone jumps them,
// in the order given (services/chainNumber.ts reserveChainNumbers). One id from
// the +1 button, several from Number all. Answers { reserved: [{ id,
// chainLabel }] } for every signature that holds a number afterwards.
mapsRouter.post('/:mapId/systems/:systemId/chain-numbers', async (req, res) => {
  const { mapId, systemId } = req.params;
  const sigIds = (req.body as { sigIds?: unknown }).sigIds;
  if (!UUID_RE.test(mapId) || !UUID_RE.test(systemId) || !Array.isArray(sigIds) || !sigIds.length
      || sigIds.length > 100 || sigIds.some((x) => typeof x !== 'string' || !UUID_RE.test(x))) {
    res.status(400).json({ error: 'invalid ids' }); return;
  }
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  const reserved = await reserveChainNumbers(mapId, systemId, [...new Set(sigIds as string[])]);
  if (reserved.length) publishToMap(mapId, { type: 'sig.changed', actor: null, systemId });
  for (const r of reserved) {
    if (r.systemId) publishToMap(mapId, { type: 'system.update', actor: null, id: r.systemId, updates: { chainLabel: r.chainLabel } });
  }
  res.json({ reserved: reserved.map(({ id, chainLabel }) => ({ id, chainLabel })) });
});

// Chain numbers cleared and put back by hand (services/chainNumber.ts), from
// the Bookmarks section. Turning chain numbers off leaves them on the map;
// these take them off, all or a selection, and put them back.
// GET   .../chain-numbers/cleared             -> { last, all } systems kept
// POST  .../chain-numbers/clear   { systemIds? } (none = all)
// POST  .../chain-numbers/restore { scope: 'last' | 'all' }
mapsRouter.get('/:mapId/chain-numbers/cleared', async (req, res) => {
  const { mapId } = req.params;
  if (!UUID_RE.test(mapId)) { res.status(400).json({ error: 'invalid id' }); return; }
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  res.json(await clearedChainCounts(mapId));
});

function publishChainChange(mapId: string, change: { systems: { id: string; label: string | null }[]; sigSystems: string[] }): void {
  for (const x of change.systems) publishToMap(mapId, { type: 'system.update', actor: null, id: x.id, updates: { chainLabel: x.label } });
  for (const id of change.sigSystems) publishToMap(mapId, { type: 'sig.changed', actor: null, systemId: id });
}

mapsRouter.post('/:mapId/chain-numbers/clear', async (req, res) => {
  const { mapId } = req.params;
  const ids = (req.body as { systemIds?: unknown }).systemIds;
  if (!UUID_RE.test(mapId) || (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > 2000
      || ids.some((x) => typeof x !== 'string' || !UUID_RE.test(x))))) {
    res.status(400).json({ error: 'invalid ids' }); return;
  }
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;
  const change = await clearChainNumbers(mapId, ids ? [...new Set(ids as string[])] : null);
  publishChainChange(mapId, change);
  if (change.count || change.sigSystems.length) {
    await touchMap(mapId);
    recordMapAudit(req, mapId, { action: 'map.update', targetId: mapId, details: { fields: ['chainNumbersCleared'], values: { chainNumbersCleared: change.count } } });
  }
  res.json({ cleared: change.count, ...(await clearedChainCounts(mapId)) });
});

mapsRouter.post('/:mapId/chain-numbers/restore', async (req, res) => {
  const { mapId } = req.params;
  const scope = (req.body as { scope?: unknown }).scope;
  if (!UUID_RE.test(mapId) || (scope !== 'last' && scope !== 'all')) {
    res.status(400).json({ error: 'invalid request' }); return;
  }
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;
  const change = await restoreChainNumbers(mapId, scope);
  publishChainChange(mapId, change);
  if (change.count || change.sigSystems.length) {
    await touchMap(mapId);
    recordMapAudit(req, mapId, { action: 'map.update', targetId: mapId, details: { fields: ['chainNumbersRestored'], values: { chainNumbersRestored: change.count } } });
  }
  res.json({ restored: change.count, ...(await clearedChainCounts(mapId)) });
});

// DELETE /api/maps/:mapId/systems/:systemId/signatures/:sigId/chain-number --
// clear a reserved number while its hole is unjumped. The number is not
// handed out again.
mapsRouter.delete('/:mapId/systems/:systemId/signatures/:sigId/chain-number', async (req, res) => {
  const { mapId, systemId, sigId } = req.params;
  if (!UUID_RE.test(mapId) || !UUID_RE.test(systemId) || !UUID_RE.test(sigId)) {
    res.status(400).json({ error: 'invalid ids' }); return;
  }
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  const cleared = await clearChainReservation(mapId, systemId, sigId);
  if (cleared) publishToMap(mapId, { type: 'sig.changed', actor: null, systemId });
  res.status(cleared ? 200 : 409).json({ ok: cleared });
});

// PUT /api/maps/:mapId/systems/:systemId/signatures/:sigId/chain-number { label }
// -- change the number reserved on an unjumped hole (double-click in the
// signature pane). 409 notReserved / inUse, 400 notChild or a bad label.
mapsRouter.put('/:mapId/systems/:systemId/signatures/:sigId/chain-number', async (req, res) => {
  const { mapId, systemId, sigId } = req.params;
  const label = (req.body as { label?: unknown }).label;
  if (!UUID_RE.test(mapId) || !UUID_RE.test(systemId) || !UUID_RE.test(sigId)) {
    res.status(400).json({ error: 'invalid ids' }); return;
  }
  if (typeof label !== 'string' || !label || label.length > MAX_CHAIN_LABEL_LEN || !CHAIN_LABEL_RE.test(label)) {
    res.status(400).json({ error: 'badLabel' }); return;
  }
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  const out = await setReservedNumber(mapId, systemId, sigId, label);
  if (out === 'ok') {
    publishToMap(mapId, { type: 'sig.changed', actor: null, systemId });
    res.json({ ok: true, chainLabel: label }); return;
  }
  res.status(out === 'notChild' ? 400 : 409).json({ error: out });
});

// Custom labels: '<kind>:<color>:<value>', kind t|i, color '#RRGGBB' or empty;
// legacy '<kind>:<value>' without a colour still accepted.
const CUSTOM_LABEL_PATTERNS = [
  /^t:(#[0-9a-fA-F]{6})?:.{1,40}$/,
  /^i:(#[0-9a-fA-F]{6})?:[A-Za-z0-9]{1,40}$/,
  /^t:.{1,40}$/,
  /^i:[A-Za-z0-9]{1,40}$/,
];
const SYSTEM_STATUSES = new Set(['unknown', 'visited', 'cleared']);
const MAX_SYSTEM_NOTES = 20_000; // as a backup import allows
// Accepted keys outside the plain column map, sent on to viewers when present.
/** The four side dots of a system a link can attach to. */
const HANDLE_SIDES = new Set(['top', 'right', 'bottom', 'left']);

const SYSTEM_UPDATE_EXTRA_KEYS = ['keep', 'intel', 'tag', 'alias', 'labels', 'customLabels', 'lockedSides', 'chainLabel', 'position'];

/** The first plain system field that is the wrong type or too big, if any. */
export function invalidSystemField(u: Record<string, unknown>): string | null {
  const str = (v: unknown, max: number, nullable = false) =>
    (nullable && v === null) || (typeof v === 'string' && v.length <= max);
  if ('name' in u && !str(u.name, 64)) return 'name';
  if ('systemClass' in u && !str(u.systemClass, 16)) return 'systemClass';
  if ('effect' in u && !str(u.effect, 64, true)) return 'effect';
  if ('regionName' in u && !str(u.regionName, 64, true)) return 'regionName';
  if ('npcType' in u && !str(u.npcType, 64, true)) return 'npcType';
  if ('notes' in u && !str(u.notes, MAX_SYSTEM_NOTES, true)) return 'notes';
  if ('status' in u && !(typeof u.status === 'string' && SYSTEM_STATUSES.has(u.status))) return 'status';
  if ('isHome' in u && typeof u.isHome !== 'boolean') return 'isHome';
  if ('locked' in u && typeof u.locked !== 'boolean') return 'locked';
  if ('statics' in u && !(Array.isArray(u.statics) && u.statics.length <= 6
      && u.statics.every((x) => typeof x === 'string' && x.length <= 8))) return 'statics';
  return null;
}

// POST /api/maps/:mapId/positions — move many systems in one request
// ({ positions: [{ id, x, y }] }, up to 1,000). A redraw or a dragged selection
// used to send one PATCH per system: on a big map that ran into the rate limit
// (the rest were lost) and queued every other request behind them. Same rules
// as a single move; viewers get the same system.update per system.
const MAX_BULK_POSITIONS = 1000;
mapsRouter.post('/:mapId/positions', async (req, res) => {
  const { mapId } = req.params;
  const list = (req.body as { positions?: unknown })?.positions;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_BULK_POSITIONS) {
    res.status(400).json({ error: `positions must be 1-${MAX_BULK_POSITIONS} entries` }); return;
  }
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6;
  const ids: string[] = [], xs: number[] = [], ys: number[] = [];
  const seen = new Set<string>();
  for (const p of list as Array<{ id?: unknown; x?: unknown; y?: unknown }>) {
    if (!p || typeof p.id !== 'string' || !UUID_RE.test(p.id) || !num(p.x) || !num(p.y)) {
      res.status(400).json({ error: 'invalid position' }); return;
    }
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    ids.push(p.id); xs.push(p.x as number); ys.push(p.y as number);
  }
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;

  const { rows } = await db.query<{ id: string; x: number; y: number }>(
    `UPDATE map_systems ms
        SET position_x = v.x, position_y = v.y, last_activity_at = NOW()
       FROM unnest($2::uuid[], $3::float8[], $4::float8[]) AS v(id, x, y)
      WHERE ms.id = v.id AND ms.map_id = $1
      RETURNING ms.id, v.x, v.y`,
    [mapId, ids, xs, ys],
  );
  if (rows.length) await touchMap(mapId);
  const actor = req.get('x-client-id') ?? null;
  for (const r of rows) {
    publishToMap(mapId, { type: 'system.update', actor, id: r.id, updates: { position: { x: r.x, y: r.y } } });
  }
  res.json({ ok: true, moved: rows.length });
});

mapsRouter.patch('/:mapId/systems/:systemId', async (req, res) => {
  const { mapId, systemId } = req.params;
  const updates = { ...(req.body as Record<string, unknown>) };

  // Same rule as create: for a system that resolves to a real one, the SDE owns
  // class / effect / statics, so drop any attempt to edit them rather than
  // letting the map drift from the game. Everything else on the row is the
  // user's (name, notes, status, home, lock, alias, intel).
  if ('systemClass' in updates || 'effect' in updates || 'statics' in updates) {
    const { rows } = await db.query<{ eve: number | null }>(
      `SELECT eve_system_id AS eve FROM map_systems WHERE id = $1 AND map_id = $2`,
      [systemId, mapId],
    );
    if (rows.length && await sdeSystemFacts(rows[0].eve)) {
      delete updates.systemClass;
      delete updates.effect;
      delete updates.statics;
    }
  }

  // Check each plain column's type and size. These are written to the row and
  // sent on to every viewer of the map, so nothing unchecked gets through.
  const bad = invalidSystemField(updates);
  if (bad) { res.status(400).json({ error: `invalid ${bad}` }); return; }

  // map camelCase → snake_case for the DB columns we accept
  const colMap: Record<string, string> = {
    name: 'name', systemClass: 'system_class', effect: 'effect', statics: 'statics',
    regionName: 'region_name', npcType: 'npc_type',
    status: 'status', isHome: 'is_home', locked: 'locked', notes: 'notes',
  };
  if ('keep' in updates && typeof updates.keep !== 'boolean') {
    res.status(400).json({ error: 'invalid keep' }); return;
  }
  if ('keep' in updates) colMap.keep = 'keep';

  const sets: string[] = [];
  const vals: unknown[] = [];

  for (const [key, col] of Object.entries(colMap)) {
    if (key in updates) {
      sets.push(`${col} = $${vals.length + 1}`);
      vals.push(updates[key]);
    }
  }

  // Intel tag. Accepts:
  //   - null              → clears the tag
  //   - 'friendly' | 'hostile' | 'occupied' | 'empty'  → built-ins
  //   - any [A-Za-z0-9-]{1,64} string                  → user-defined custom
  //     intel id (UUID generated client-side; label + colour live in
  //     ui_settings.nexum.customIntel for the user that set the tag).
  // The charset cap stops a stale client from stuffing arbitrary text into
  // a `data-intel` attribute that selector rules might choke on.
  if ('intel' in updates) {
    const v = updates.intel;
    const VALID_INTEL_RE = /^[A-Za-z0-9-]{1,64}$/;
    if (v !== null && !(typeof v === 'string' && VALID_INTEL_RE.test(v))) {
      res.status(400).json({ error: 'invalid intel value' }); return;
    }
    sets.push(`intel = $${vals.length + 1}`);
    vals.push(v);
  }

  // Single-character quick tag (one A-Z / 0-9 char), or null to clear. The
  // strict charset stops a stale client stuffing arbitrary text into the badge.
  if ('tag' in updates) {
    const v = updates.tag;
    if (v !== null && !(typeof v === 'string' && /^[A-Za-z0-9]$/.test(v))) {
      res.status(400).json({ error: 'invalid tag' }); return;
    }
    sets.push(`tag = $${vals.length + 1}`);
    vals.push(v);
  }

  // Display-only alias — a label shown in place of the real system name. A string
  // (trimmed, ≤32 chars) or null to clear; empty/whitespace also clears. Purely
  // cosmetic — the real `name` still drives all matching/topology.
  if ('alias' in updates) {
    const v = updates.alias;
    if (v !== null && typeof v !== 'string') { res.status(400).json({ error: 'invalid alias' }); return; }
    const clean = typeof v === 'string' ? v.trim().slice(0, 32) : '';
    sets.push(`alias = $${vals.length + 1}`);
    vals.push(clean || null);
    updates.alias = clean || null;
  }

  // Predefined labels — applied as coloured pills above the node. A subset of
  // the fixed id set; deduped before storing.
  if ('labels' in updates) {
    const v = updates.labels;
    const ALLOWED = new Set(['a', 'b', 'c', '1', '2', '3']);
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !ALLOWED.has(x))) {
      res.status(400).json({ error: 'invalid labels' }); return;
    }
    sets.push(`labels = $${vals.length + 1}`);
    vals.push([...new Set(v as string[])]);
    updates.labels = [...new Set(v as string[])];
  }

  // Locked sides: a subset of the four side dots; every link on one stays
  // there through moves and layout tools. Deduped before storing.
  if ('lockedSides' in updates) {
    const v = updates.lockedSides;
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !HANDLE_SIDES.has(x))) {
      res.status(400).json({ error: 'invalid lockedSides' }); return;
    }
    const clean = [...new Set(v as string[])];
    sets.push(`locked_sides = $${vals.length + 1}`);
    vals.push(clean);
    updates.lockedSides = clean;
  }

  // Custom labels — up to 3 entries, each '<kind>:<color>:<value>' where kind
  // is t|i, color is '#RRGGBB' or empty, value is text (<=40 chars) or a
  // Phosphor icon name. Legacy '<kind>:<value>' (no colour) still accepted.
  if ('customLabels' in updates) {
    const v = updates.customLabels;
    const valid = (s: unknown) => typeof s === 'string' && CUSTOM_LABEL_PATTERNS.some((re) => re.test(s));
    if (!Array.isArray(v) || v.length > 3 || v.some((x) => !valid(x))) {
      res.status(400).json({ error: 'invalid customLabels' }); return;
    }
    sets.push(`custom_labels = $${vals.length + 1}`);
    vals.push(v);
  }

  // Chain number set or cleared by hand (services/chainNumber.ts): digits,
  // with dots between parts past 9; empty or null clears it.
  if ('chainLabel' in updates) {
    const v = updates.chainLabel;
    const clean = typeof v === 'string' ? v.trim() : '';
    if ((v !== null && typeof v !== 'string') || (clean && (clean.length > MAX_CHAIN_LABEL_LEN || !CHAIN_LABEL_RE.test(clean)))) {
      res.status(400).json({ error: 'invalid chainLabel' }); return;
    }
    sets.push(`chain_label = $${vals.length + 1}`);
    vals.push(clean || null);
    updates.chainLabel = clean || null;
  }

  // handle position separately
  if (updates.position && typeof updates.position === 'object') {
    const pos = updates.position as { x?: unknown; y?: unknown };
    const ok = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6);
    if (!ok(pos.x) || !ok(pos.y)) { res.status(400).json({ error: 'invalid position' }); return; }
    if (pos.x !== undefined) { sets.push(`position_x = $${vals.length + 1}`); vals.push(pos.x); }
    if (pos.y !== undefined) { sets.push(`position_y = $${vals.length + 1}`); vals.push(pos.y); }
    updates.position = { ...(pos.x !== undefined ? { x: pos.x } : {}), ...(pos.y !== undefined ? { y: pos.y } : {}) };
  }

  if (!sets.length) { res.status(400).json({ error: 'Nothing to update' }); return; }

  // Notes and Keep are content, not topology — they pass through even when an
  // admin has locked the map. Anything else (move, rename, status…) requires
  // the strict lock-aware check.
  const isNotesOnly = Object.keys(updates).length > 0
    && Object.keys(updates).every((k) => k === 'notes' || k === 'keep');
  const access = isNotesOnly
    ? await requireMapContentWrite(res, mapId, req)
    : await requireMapWrite(res, mapId, req);
  if (!access) return;

  // The number before a hand edit: what was beneath it goes if it changes.
  const oldChain = 'chainLabel' in updates
    ? (await db.query<{ label: string | null }>(
        `SELECT chain_label AS label FROM map_systems WHERE id = $1 AND map_id = $2`, [systemId, mapId])).rows[0]?.label ?? null
    : null;
  // A number someone else has, or with numbers beneath it still on the map:
  // refused, so no two holes ever share a number.
  if (typeof updates.chainLabel === 'string' && updates.chainLabel !== oldChain) {
    const check = await chainLabelCheck(mapId, systemId, oldChain, updates.chainLabel);
    if (check !== 'ok') {
      res.status(409).json({ error: check === 'beneath' ? 'chain_label_beneath_own' : 'chain_label_in_use' }); return;
    }
  }

  // Append last_activity_at = NOW() to mark this system as active.
  const { rows: updated } = await db.query<{ name: string; alias: string | null }>(
    `UPDATE map_systems SET ${sets.join(', ')}, last_activity_at = NOW() WHERE id = $${vals.length + 1} AND map_id = $${vals.length + 2}
     RETURNING name, alias`,
    [...vals, systemId, mapId],
  );
  await touchMap(mapId);
  // Only what was accepted goes out; the request body can carry anything.
  const sent: Record<string, unknown> = {};
  for (const k of [...Object.keys(colMap), ...SYSTEM_UPDATE_EXTRA_KEYS]) if (k in updates) sent[k] = updates[k];
  publishToMap(mapId, { type: 'system.update', actor: req.get('x-client-id') ?? null, id: systemId, updates: sent });
  // Renumbered by hand: the numbers beneath it move with it (7 to 3 takes 71
  // to 31). Cleared: they go.
  if ('chainLabel' in updates && updated.length && oldChain && oldChain !== updates.chainLabel) {
    if (typeof updates.chainLabel === 'string') {
      const moved = await moveChainNumbers(mapId, oldChain, updates.chainLabel);
      for (const m of moved.systems) publishToMap(mapId, { type: 'system.update', actor: null, id: m.id, updates: { chainLabel: m.label } });
      for (const id of moved.sigSystems) publishToMap(mapId, { type: 'sig.changed', actor: null, systemId: id });
    } else {
      await publishOrphanDrop(mapId, oldChain);
      for (const id of await clearReservationsFor(mapId, oldChain)) publishToMap(mapId, { type: 'sig.changed', actor: null, systemId: id });
    }
  }
  // Holes reserved here that still don't fit its number lose it.
  if ('chainLabel' in updates && updated.length && (await dropStaleReservations(mapId, systemId))) {
    publishToMap(mapId, { type: 'sig.changed', actor: null, systemId });
  }
  // Moving a node isn't a change worth auditing; anything else on the row is.
  const changed = Object.keys(sent).filter((k) => k !== 'position');
  if (updated.length && changed.length) {
    recordMapAudit(req, mapId, { action: 'system.update', targetId: systemId, subject: systemLabel(updated[0]), details: { fields: changed } });
  }
  res.json({ ok: true });
});

/** Drop the chain numbers beneath one that's gone, and tell the map. */
async function publishOrphanDrop(mapId: string, label: string | null): Promise<void> {
  const { systems, sigSystems } = await dropOrphanedChainNumbers(mapId, label);
  for (const id of systems) publishToMap(mapId, { type: 'system.update', actor: null, id, updates: { chainLabel: null } });
  for (const systemId of sigSystems) publishToMap(mapId, { type: 'sig.changed', actor: null, systemId });
}

// Body (optional): `farSigs` says what happens to the signatures in other
// systems that led here -- 'delete' (the cleanup sweeps; one whose hole may
// still be open is only cleared, see mapTrash.ts) or 'clear' where they
// lead (a delete by hand). Left alone without it. `alsoRemoving` lists the
// other systems going in the same action, whose signatures go with them.
mapsRouter.delete('/:mapId/systems/:systemId', async (req, res) => {
  const { mapId, systemId } = req.params;
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;
  const body = (req.body ?? {}) as { farSigs?: unknown; alsoRemoving?: unknown };
  const farMode = body.farSigs === 'delete' || body.farSigs === 'clear' ? body.farSigs : null;
  const alsoGoing = Array.isArray(body.alsoRemoving)
    ? body.alsoRemoving.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)) : [];
  let farSigs: FarSig[] = [];
  // Keep a copy of the system and everything the delete takes with it, so
  // undo can put all of it back (services/mapTrash.ts).
  let removed: { name: string; alias: string | null; chainLabel: string | null }[] = [];
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if (UUID_RE.test(systemId)) {
      farSigs = await trashSystem(client, mapId, systemId, req.session.userId ?? null,
        farMode ? { mode: farMode, alsoGoing } : undefined) ?? [];
    }
    ({ rows: removed } = await client.query<{ name: string; alias: string | null; chainLabel: string | null }>(
      `DELETE FROM map_systems WHERE id = $1 AND map_id = $2 RETURNING name, alias, chain_label AS "chainLabel"`, [systemId, mapId],
    ));
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  if (removed.length > 0) {
    db.query(
      `INSERT INTO user_events (user_id, event_type, map_id) VALUES ($1, 'system_delete', $2)`,
      [req.session.userId, mapId],
    ).catch(console.error);
    publishToMap(mapId, { type: 'system.remove', actor: req.get('x-client-id') ?? null, id: systemId });
    await publishOrphanDrop(mapId, removed[0].chainLabel);
    // The hole that gave it its number gives it up too, as when the number is
    // cleared by hand: a static rolled and its system deleted left the old
    // hole holding "1" until rescanned, so the new static couldn't be 1.
    if (removed[0].chainLabel) {
      for (const id of await clearReservationsFor(mapId, removed[0].chainLabel)) {
        publishToMap(mapId, { type: 'sig.changed', actor: null, systemId: id });
      }
    }
    recordMapAudit(req, mapId, { action: 'system.remove', targetId: systemId, subject: systemLabel(removed[0]) });
    // To everyone, the pilot who deleted it too: their signature pane may be
    // showing one of these systems.
    for (const id of new Set(farSigs.map((s) => s.systemId))) publishToMap(mapId, { type: 'sig.changed', actor: null, systemId: id });
    for (const s of farSigs) {
      inSystemLabel(mapId, s.systemId, s.sigId)
        .then((subject) => recordMapAudit(req, mapId, s.deleted
          ? { action: 'signature.remove', targetId: s.id, subject }
          : { action: 'signature.update', targetId: s.id, subject, details: { fields: ['whLeadsTo'], values: { whLeadsTo: '' } } }))
        .catch(console.error);
    }
  }
  await touchMap(mapId);
  res.json({ ok: true });
});

// POST /api/maps/:mapId/systems/:systemId/restore
// Undo of a delete: the system back with its signatures, anomalies, structures,
// connections and jump logs. Only the pilot who deleted it, within the hour.
mapsRouter.post('/:mapId/systems/:systemId/restore', async (req, res) => {
  const { mapId, systemId } = req.params;
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;
  if (!UUID_RE.test(systemId)) { res.status(404).json({ error: 'restore_unavailable' }); return; }
  const restored = await restoreSystem(mapId, systemId, req.session.userId!);
  if (!restored || !restored.system) { res.status(404).json({ error: 'restore_unavailable' }); return; }
  const actor = req.get('x-client-id') ?? null;
  // Into the same system someone has re-added meanwhile: it's already on
  // everyone's map, so only its contents changed.
  if (restored.systemId === systemId) publishToMap(mapId, { type: 'system.add', actor, system: restored.system });
  for (const connection of restored.connections) publishToMap(mapId, { type: 'connection.add', actor, connection });
  for (const id of new Set([restored.systemId, ...restored.farSystems])) publishToMap(mapId, { type: 'sig.changed', actor: null, systemId: id });
  publishToMap(mapId, { type: 'anom.changed', actor: null, systemId: restored.systemId });
  publishToMap(mapId, { type: 'structure.changed', actor: null, systemId: restored.systemId });
  await touchMap(mapId);
  recordMapAudit(req, mapId, {
    action: 'system.restore', targetId: restored.systemId,
    subject: systemLabel({ name: String(restored.system.name), alias: (restored.system.alias as string | null) ?? null }),
  });
  res.json(restored);
});

// ── Connections ───────────────────────────────────────────────────────────────

mapsRouter.post('/:mapId/connections', async (req, res) => {
  const { mapId } = req.params;
  const { id, sourceId, targetId, sourceHandle, targetHandle, connectionType, massStatus, timeStatus, size, type, scoutConnectionId, sourceEveId, targetEveId } = req.body;

  const access = await requireMapWrite(res, mapId, req, true);
  if (!access) return;

  // Same rule for the link a jump implies: one end has to be where the caller
  // actually is. Drawing a connection between two other systems isn't movement
  // and is refused.
  if (access.accessKind !== 'owner' && !canEditTopology(authUser(req).role)) {
    if (!(await contributorMayLinkSystems(req, String(sourceId), String(targetId)))) {
      res.status(403).json({
        error: 'topology_forbidden',
        message: 'Your role can only create the connection your own jump makes.',
      });
      return;
    }
  }

  // Auto-classify in-game gates: a connection between two stargate-adjacent SDE
  // systems is a gate, not a wormhole. Only when the client sent the default
  // 'standard' (a fresh connection carries no wh type yet, so nothing to
  // protect) — an explicit 'gate'/'jumpgate' from the client is respected.
  // Failures (e.g. map_stargates not seeded) leave it as-is.
  let effectiveType: string = connectionType ?? 'standard';
  if (effectiveType === 'standard') {
    try {
      let adjacent = false;
      if (typeof sourceEveId === 'number' && typeof targetEveId === 'number') {
        // Classify straight from the eve ids the client supplied — robust to the
        // freshly-jumped-to system's row not being committed yet (a jump POSTs
        // the new system and this connection near-simultaneously, and the old
        // map_systems join could race the insert and mis-tag the gate as a hole).
        const adj = await db.query(
          `SELECT 1 FROM map_stargates g
            WHERE (g.system_id = $1 AND g.destination_system_id = $2)
               OR (g.system_id = $2 AND g.destination_system_id = $1)
            LIMIT 1`,
          [sourceEveId, targetEveId],
        );
        adjacent = (adj.rowCount ?? 0) > 0;
      } else {
        const adj = await db.query(
          `SELECT 1 FROM map_systems s, map_systems t
            WHERE s.id = $1 AND t.id = $2
              AND s.eve_system_id IS NOT NULL AND t.eve_system_id IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM map_stargates g
                 WHERE (g.system_id = s.eve_system_id AND g.destination_system_id = t.eve_system_id)
                    OR (g.system_id = t.eve_system_id AND g.destination_system_id = s.eve_system_id)
              )
            LIMIT 1`,
          [sourceId, targetId],
        );
        adjacent = (adj.rowCount ?? 0) > 0;
      }
      if (adjacent) effectiveType = 'gate';
    } catch { /* stargate table absent / query failed — keep client's type */ }
  }

  // A client-supplied 'gate'/'jumpgate'/'cyno' was previously taken on trust, so
  // an impossible edge (a stargate between two wormhole systems) could be
  // created outright. Anything auto-classified above passes by construction.
  const typeError = await connectionTypeError(
    effectiveType,
    (typeof sourceEveId === 'number' && typeof targetEveId === 'number')
      ? { sourceEveId, targetEveId }
      : await systemEveIds(sourceId, targetId),
  );
  if (typeError) { res.status(400).json({ error: typeError }); return; }

  // Both ends must be systems on THIS map. The foreign key only proves they
  // exist somewhere, so a link to another map's system was accepted. Missing
  // answers like the FK race below (409, the client retries).
  const ends = await db.query(
    `SELECT 1 FROM map_systems WHERE map_id = $1 AND id = ANY($2::uuid[])`,
    [mapId, [...new Set([String(sourceId), String(targetId)])]],
  ).catch(() => null);
  if (!ends || (ends.rowCount ?? 0) !== new Set([String(sourceId), String(targetId)]).size) {
    res.status(409).json({ error: 'Endpoint system missing — refresh and retry' });
    return;
  }

  let inserted = 0;
  try {
    // `type` (the wormhole code) is accepted on create as well as on update.
    // It used to be update-only on the reasoning that a fresh connection
    // carries no type yet -- true when a hole is drawn by hand or by a jump,
    // but not when it is copied from eve-scout, which knows the code up front.
    // Patching it afterwards is not an option: this POST is deferred until
    // both endpoints exist, so a follow-up PATCH can overtake it and be lost.
    const ins = await db.query(
      `INSERT INTO map_connections
         (id, map_id, source_id, target_id, source_handle, target_handle,
          connection_type, mass_status, time_status, size, wh_type, scout_connection_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (id) DO NOTHING`,
      [id, mapId, sourceId, targetId, sourceHandle ?? null, targetHandle ?? null,
       effectiveType, massStatus ?? null, timeStatus ?? null, size ?? 'large',
       typeof type === 'string' && type.trim() ? type.trim().toUpperCase() : null,
       typeof scoutConnectionId === 'string' && scoutConnectionId ? scoutConnectionId : null],
    );
    inserted = ins.rowCount ?? 0;
  } catch (err) {
    // FK violation = one of the endpoint systems doesn't exist on the
    // server (likely a client race: connection POST arrived before its
    // system POST). Returning 409 lets the client retry rather than
    // crashing the whole node and freezing every other user on the map.
    if ((err as { code?: string }).code === '23503') {
      log.warn(`Connection FK violation on map ${mapId}: ${(err as { detail?: string }).detail ?? 'unknown'}`);
      res.status(409).json({ error: 'Endpoint system missing — refresh and retry' });
      return;
    }
    throw err;
  }
  await touchMap(mapId);
  // Re-read the canonical row so remote clients get the full MapConnection shape.
  db.query(
    `SELECT ${CONNECTION_COLS} FROM map_connections WHERE id = $1 AND map_id = $2`,
    [id, mapId],
  ).then(({ rows }) => {
    if (rows[0]) publishToMap(mapId, { type: 'connection.add', actor: req.get('x-client-id') ?? null, connection: rows[0] });
  }).catch(console.error);
  // Broadcast a genuinely new wormhole connection — not a duplicate-id retry,
  // and not an in-game gate/Ansiblex. If no sig backs it yet (manual connect
  // before scanning), this is a no-op that leaves discord_notified false, so
  // the later type PATCH from sig auto-detect fires it instead.
  if (inserted > 0 && effectiveType === 'standard') {
    maybeBroadcastConnection(access, mapId, id, req.session.characterName ?? null);
  }
  if (inserted > 0) {
    connectionLabel(mapId, String(sourceId), String(targetId))
      .then((label) => recordMapAudit(req, mapId, { action: 'connection.add', targetId: id, subject: label, details: { values: { connectionType: effectiveType } } }))
      .catch(console.error);
  }
  // Return the resolved type so the originating client can reflect an
  // auto-classified gate without waiting for a reload.
  res.status(201).json({ ok: true, connectionType: effectiveType });
});

// POST /api/maps/:mapId/reclassify-gates — one-shot repair. Retype 'standard'
// (wormhole) connections whose two endpoints are actually stargate-adjacent
// (per the SDE map_stargates) to 'gate'. Fixes maps built while map_stargates
// was unseeded, or connections created before gate auto-classification, where
// gate hops piled up as wormhole lines. Never touches a connection carrying a
// wormhole type (a real scanned hole) or one already typed gate/jumpgate.
mapsRouter.post('/:mapId/reclassify-gates', async (req, res) => {
  const { mapId } = req.params;
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;
  try {
    const { rows } = await db.query<{ id: string }>(
      `UPDATE map_connections c
          SET connection_type = 'gate'
        WHERE c.map_id = $1
          AND c.connection_type = 'standard'
          AND (c.wh_type IS NULL OR c.wh_type = '')
          AND EXISTS (
            SELECT 1 FROM map_systems s, map_systems t
             WHERE s.id = c.source_id AND t.id = c.target_id
               AND s.eve_system_id IS NOT NULL AND t.eve_system_id IS NOT NULL
               AND EXISTS (
                 SELECT 1 FROM map_stargates g
                  WHERE (g.system_id = s.eve_system_id AND g.destination_system_id = t.eve_system_id)
                     OR (g.system_id = t.eve_system_id AND g.destination_system_id = s.eve_system_id)
               )
          )
        RETURNING c.id`,
      [mapId],
    );
    if (rows.length > 0) {
      await touchMap(mapId);
      // Server-originated → actor null so every viewer applies the retype live.
      for (const r of rows) {
        publishToMap(mapId, { type: 'connection.update', actor: null, id: r.id, updates: { connectionType: 'gate' } });
      }
    }
    res.json({ ok: true, reclassified: rows.length });
  } catch (err) {
    log.error(`reclassify-gates failed for map ${mapId}:`, err);
    res.status(500).json({ error: 'Reclassify failed' });
  }
});

// Re-pick every connection's attach handles for a fresh set of system positions
// — the server-side equivalent of the client "optimise connections" — so a
// layout repair also tidies which side of each node its lines meet. Mirrors the
// client's pickHandles() (pure dx/dy geometry). Bulk-updates only the changed
// handles and broadcasts them; a connection whose endpoints aren't both in `pos`
// is skipped.
async function optimizeConnectionHandles(
  mapId: string,
  pos: Map<string, { x: number; y: number }>,
  conns: { id: string; sourceId: string; targetId: string; sourceHandle: string | null; targetHandle: string | null;
    sourceHandleLocked?: boolean; targetHandleLocked?: boolean }[],
): Promise<void> {
  const changed: { id: string; sh: string; th: string }[] = [];
  // Links on a locked side of their system stay on it.
  const { rows: sideRows } = await db.query<{ id: string; sides: string[] }>(
    `SELECT id::text AS id, locked_sides AS sides FROM map_systems WHERE map_id = $1 AND cardinality(locked_sides) > 0`,
    [mapId],
  );
  const lockedSides = new Map(sideRows.map((r) => [r.id, new Set(r.sides)]));
  const keep = (locked: boolean | undefined, sysId: string, handle: string | null) =>
    !!handle && (!!locked || !!lockedSides.get(sysId)?.has(handle));
  for (const c of conns) {
    const s = pos.get(c.sourceId), t = pos.get(c.targetId);
    if (!s || !t) continue;
    const dx = t.x - s.x, dy = t.y - s.y;
    const [pickedS, pickedT] = Math.abs(dx) >= Math.abs(dy)
      ? (dx >= 0 ? ['right', 'left'] : ['left', 'right'])
      : (dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom']);
    // An end locked to its side stays there.
    const sh = keep(c.sourceHandleLocked, c.sourceId, c.sourceHandle) ? c.sourceHandle! : pickedS;
    const th = keep(c.targetHandleLocked, c.targetId, c.targetHandle) ? c.targetHandle! : pickedT;
    if (c.sourceHandle !== sh || c.targetHandle !== th) changed.push({ id: c.id, sh, th });
  }
  if (!changed.length) return;
  const values: string[] = [];
  const params: unknown[] = [mapId];
  let i = 2;
  for (const c of changed) {
    values.push(`($${i}::text, $${i + 1}::text, $${i + 2}::text)`);
    params.push(c.id, c.sh, c.th);
    i += 3;
  }
  await db.query(
    `UPDATE map_connections AS m
        SET source_handle = v.sh, target_handle = v.th
       FROM (VALUES ${values.join(',')}) AS v(id, sh, th)
      WHERE m.id::text = v.id AND m.map_id = $1`,
    params,
  );
  for (const c of changed) {
    publishToMap(mapId, { type: 'connection.update', actor: null, id: c.id, updates: { sourceHandle: c.sh, targetHandle: c.th } });
  }
}

// POST /api/maps/:mapId/geographic-layout — one-shot "tidy layout". Geography in
// EVE is only meaningful *within* a region (systems in one region sit close;
// regions are galactically far apart), so a single global scale would collapse
// each region into an unreadable pile. Instead we (1) group resolved K-space
// systems by their SDE region and lay each region out in its true local shape
// (scaled to a readable pitch, de-overlapped); (2) pack the region blobs
// compactly onto the canvas; (3) drop wormhole / unresolved systems next to
// whatever they connect to. Locked systems stay put and act as fixed anchors.
// Nothing ever overlaps.
// With { systemIds } it tidies just those: every other system stays where it
// is (like a locked one), and the tidied group lands where it already was.
mapsRouter.post('/:mapId/geographic-layout', async (req, res) => {
  const { mapId } = req.params;
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;
  try {
    const [sysQ, connQ] = await Promise.all([
      db.query<{ id: string; eveId: number | null; regionId: number | null; px: number | null; py: number | null; locked: boolean; curX: number | null; curY: number | null }>(
        `SELECT ms.id, ms.eve_system_id AS "eveId", ms.locked,
                ms.position_x AS "curX", ms.position_y AS "curY",
                s.pos2d_x AS px, s.pos2d_y AS py, s.region_id AS "regionId"
           FROM map_systems ms
           LEFT JOIN solar_systems s ON s.id = ms.eve_system_id
          WHERE ms.map_id = $1`,
        [mapId],
      ),
      db.query<{ id: string; sourceId: string; targetId: string; sourceHandle: string | null; targetHandle: string | null; type: string }>(
        `SELECT id, source_id AS "sourceId", target_id AS "targetId", connection_type AS "type",
                source_handle AS "sourceHandle", target_handle AS "targetHandle",
                source_handle_locked AS "sourceHandleLocked", target_handle_locked AS "targetHandleLocked"
           FROM map_connections WHERE map_id = $1`,
        [mapId],
      ),
    ]);
    // Only these systems, when given: the rest are held like locked ones.
    const rawIds = (req.body as { systemIds?: unknown } | undefined)?.systemIds;
    const only = Array.isArray(rawIds)
      ? new Set(rawIds.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)))
      : null;
    if (only && only.size < 2) { res.status(400).json({ error: 'systemIds needs two or more systems' }); return; }
    const sysRows = only ? sysQ.rows.map((r) => (only.has(r.id) ? r : { ...r, locked: true })) : sysQ.rows;
    if (sysRows.length < 2) { res.json({ ok: true, repositioned: 0 }); return; }
    // The de-overlap is O(n^2) per sweep; same ceiling as untangle (it runs
    // in a worker thread now, but still takes a core while it does).
    if (sysRows.length > MAX_UNTANGLE_SYSTEMS) {
      res.status(413).json({ error: 'too_large', max: MAX_UNTANGLE_SYSTEMS }); return;
    }

    const { placed, movable } = await runLayout(mapId, req.session.userId ?? null, { kind: 'geographic', systems: sysQ.rows, connections: connQ.rows, onlyIds: only ? [...only] : null });
    if (!movable.length) { res.json({ ok: true, repositioned: 0 }); return; }

    const values: string[] = [];
    const params: unknown[] = [mapId];
    let i = 2;
    for (const p of movable) {
      values.push(`($${i}::text, $${i + 1}::float8, $${i + 2}::float8)`);
      params.push(p.id, p.x, p.y);
      i += 3;
    }
    await db.query(
      `UPDATE map_systems AS m
          SET position_x = v.px, position_y = v.py
         FROM (VALUES ${values.join(',')}) AS v(id, px, py)
        WHERE m.id::text = v.id AND m.map_id = $1`,
      params,
    );
    await touchMap(mapId);
    for (const p of movable) {
      publishToMap(mapId, { type: 'system.update', actor: null, id: p.id, updates: { position: { x: p.x, y: p.y } } });
    }
    // Also optimise connection handles for the new positions (runs the client's
    // "optimise connections" server-side, for every client, in one shot).
    await optimizeConnectionHandles(mapId, placed, connQ.rows);
    res.json({ ok: true, repositioned: movable.length });
  } catch (err) {
    if (err instanceof LayoutTimeoutError) { res.status(503).json({ error: 'layout_timeout' }); return; }
    if (err instanceof LayoutBusyError) { res.status(429).json({ error: 'layout_busy' }); return; }
    log.error(`geographic-layout failed for map ${mapId}:`, err);
    res.status(500).json({ error: 'Layout failed' });
  }
});

// POST /api/maps/:mapId/untangle-layout — one-shot "untangle". Per connected
// component: a force-directed (Fruchterman-Reingold) pass settles every system
// ~one hop from its neighbours (single-connection "leaf" systems snap next to
// theirs) and drops crossings; then an orthogonalisation pass nudges most links
// onto horizontal/vertical so the result reads like a tidy hand-arranged map
// while staying compact. Normalised to a readable edge length, de-overlapped,
// shelf-packed. Locked systems stay put; connection handles re-picked after.
mapsRouter.post('/:mapId/untangle-layout', async (req, res) => {
  const { mapId } = req.params;
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;
  try {
    const [sysQ, connQ] = await Promise.all([
      db.query<{ id: string; locked: boolean; curX: number | null; curY: number | null }>(
        `SELECT id, locked, position_x AS "curX", position_y AS "curY" FROM map_systems WHERE map_id = $1`,
        [mapId],
      ),
      db.query<{ id: string; sourceId: string; targetId: string; sourceHandle: string | null; targetHandle: string | null }>(
        `SELECT id, source_id AS "sourceId", target_id AS "targetId",
                source_handle AS "sourceHandle", target_handle AS "targetHandle",
                source_handle_locked AS "sourceHandleLocked", target_handle_locked AS "targetHandleLocked"
           FROM map_connections WHERE map_id = $1`,
        [mapId],
      ),
    ]);
    const sysRows = sysQ.rows;
    if (sysRows.length < 2) { res.json({ ok: true, repositioned: 0 }); return; }

    if (sysRows.length > MAX_UNTANGLE_SYSTEMS) {
      res.status(413).json({ error: 'too_large', max: MAX_UNTANGLE_SYSTEMS });
      return;
    }
    const { placed, movable } = await runLayout(mapId, req.session.userId ?? null, { kind: 'untangle', systems: sysRows, connections: connQ.rows });
    if (!movable.length) { res.json({ ok: true, repositioned: 0 }); return; }

    const values: string[] = [];
    const params: unknown[] = [mapId];
    let i = 2;
    for (const p of movable) {
      values.push(`($${i}::text, $${i + 1}::float8, $${i + 2}::float8)`);
      params.push(p.id, p.x, p.y);
      i += 3;
    }
    await db.query(
      `UPDATE map_systems AS m
          SET position_x = v.px, position_y = v.py
         FROM (VALUES ${values.join(',')}) AS v(id, px, py)
        WHERE m.id::text = v.id AND m.map_id = $1`,
      params,
    );
    await touchMap(mapId);
    for (const p of movable) {
      publishToMap(mapId, { type: 'system.update', actor: null, id: p.id, updates: { position: { x: p.x, y: p.y } } });
    }
    // Also optimise connection handles for the new positions (runs the client's
    // "optimise connections" server-side, for every client, in one shot).
    await optimizeConnectionHandles(mapId, placed, connQ.rows);
    res.json({ ok: true, repositioned: movable.length });
  } catch (err) {
    if (err instanceof LayoutTimeoutError) { res.status(503).json({ error: 'layout_timeout' }); return; }
    if (err instanceof LayoutBusyError) { res.status(429).json({ error: 'layout_busy' }); return; }
    log.error(`untangle-layout failed for map ${mapId}:`, err);
    res.status(500).json({ error: 'Layout failed' });
  }
});

// Connection fields whose new value goes in the audit entry (short enums and
// codes); the rest are listed by name only.
const AUDITED_CONNECTION_VALUES = new Set(['connectionType', 'massStatus', 'timeStatus', 'size', 'type', 'broken']);

mapsRouter.patch('/:mapId/connections/:connectionId', async (req, res) => {
  const { mapId, connectionId } = req.params;

  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;

  const colMap: Record<string, string> = {
    connectionType: 'connection_type', massStatus: 'mass_status',
    timeStatus: 'time_status', size: 'size',
    sourceHandle: 'source_handle', targetHandle: 'target_handle',
    sourceHandleLocked: 'source_handle_locked', targetHandleLocked: 'target_handle_locked',
    type: 'wh_type', massUsed: 'mass_used',
    eolAt: 'eol_at', lifetimeExpiresAt: 'lifetime_expires_at', broken: 'broken', brokenAt: 'broken_at',
    flagIcon: 'flag_icon', flagNote: 'flag_note', flagBlink: 'flag_blink', flagColor: 'flag_color',
    sourceSignatureId: 'source_signature_id', targetSignatureId: 'target_signature_id',
    rollPlan: 'roll_plan',
  };

  const updates: Record<string, unknown> = { ...(req.body as Record<string, unknown>) };

  // The shared roll plan: rebuilt field by field and capped (services/rollPlan.ts).
  // Each save carries the next save count; it only lands on the plan it was
  // made from, so two rollers tapping at once can't wipe out each other's pass.
  let planRev: number | null = null;
  if ('rollPlan' in updates) {
    try { updates.rollPlan = sanitizeRollPlan(updates.rollPlan); }
    catch (err) { res.status(400).json({ error: (err as Error).message }); return; }
    if (updates.rollPlan) {
      planRev = (updates.rollPlan as { rev: number }).rev;
      if (planRev < 1) { res.status(400).json({ error: 'rollPlan needs a rev' }); return; }
    }
  }

  // Jump type: the same SDE rules the create route applies. Without this an edge
  // that couldn't be created as a gate could still be switched to one afterwards.
  if ('connectionType' in updates) {
    const next = updates.connectionType;
    if (typeof next !== 'string') { res.status(400).json({ error: 'invalid connectionType' }); return; }
    // Retyping a protected stargate would remove it as surely as deleting it.
    if (next !== 'gate' && await isProtectedGate(mapId, connectionId)) {
      res.status(409).json({ error: PROTECTED_GATE_ERROR }); return;
    }
    const ep = await connectionEndpointEveIds(mapId, connectionId);
    if (ep) {
      const err = await connectionTypeError(next, ep);
      if (err) { res.status(400).json({ error: err }); return; }
    }
  }

  // A backing signature must be one on this map: any id was taken, so a link
  // could point at (and the route overlay read) another map's signature.
  for (const key of ['sourceSignatureId', 'targetSignatureId'] as const) {
    if (!(key in updates) || updates[key] == null) continue;
    const sigId = updates[key];
    const ok = typeof sigId === 'string' && ((await db.query(
      `SELECT 1 FROM map_signatures sg JOIN map_systems ms ON ms.id = sg.system_id
        WHERE sg.id = $1::uuid AND ms.map_id = $2`,
      [sigId, mapId],
    ).catch(() => null))?.rowCount ?? 0) > 0;
    if (!ok) { res.status(400).json({ error: `invalid ${key}` }); return; }
  }

  // Validate the two time-bucket fields. The whitelist below trusts values
  // verbatim, so reject anything malformed here (a bad ISO string would 22007
  // the UPDATE and 500 the request; an unknown time_status would corrupt the
  // edge state read by every client).
  if ('timeStatus' in updates) {
    const v = updates.timeStatus;
    const VALID = ['fresh', 'moreThan24h', 'eol', 'lessThan24h', 'lessThan4h', 'lessThan1h', 'expired'];
    if (v !== null && (typeof v !== 'string' || !VALID.includes(v))) {
      res.status(400).json({ error: 'invalid timeStatus' }); return;
    }
  }
  // Whether a pilot is marking the hole end of life just now, rather than it
  // already being EOL. Read before the auto-bucketing below, which can set
  // timeStatus itself, so only an explicit mark counts.
  let markedEol = false;
  if (typeof updates.timeStatus === 'string' && EOL_STATUSES.has(updates.timeStatus)) {
    const prev = await db.query<{ timeStatus: string | null }>(
      `SELECT time_status AS "timeStatus" FROM map_connections WHERE id = $1 AND map_id = $2`,
      [connectionId, mapId],
    );
    markedEol = prev.rows.length > 0 && !EOL_STATUSES.has(prev.rows[0].timeStatus ?? '');
  }
  if ('lifetimeExpiresAt' in updates) {
    const v = updates.lifetimeExpiresAt;
    if (v !== null && (typeof v !== 'string' || Number.isNaN(Date.parse(v)))) {
      res.status(400).json({ error: 'invalid lifetimeExpiresAt' }); return;
    }
  }
  // Connection flag: a Phosphor icon export name (short) + a free-text note.
  // Both are stored verbatim below, so bound the lengths here — an unbounded
  // note would let one client bloat every viewer's map payload.
  if ('flagIcon' in updates) {
    const v = updates.flagIcon;
    if (v !== null && (typeof v !== 'string' || v.length > 64)) {
      res.status(400).json({ error: 'invalid flagIcon' }); return;
    }
  }
  if ('flagNote' in updates) {
    const v = updates.flagNote;
    if (v !== null && (typeof v !== 'string' || v.length > 200)) {
      res.status(400).json({ error: 'invalid flagNote' }); return;
    }
  }
  if ('flagBlink' in updates && typeof updates.flagBlink !== 'boolean') {
    res.status(400).json({ error: 'invalid flagBlink' }); return;
  }
  for (const k of ['sourceHandleLocked', 'targetHandleLocked'] as const) {
    if (k in updates && typeof updates[k] !== 'boolean') {
      res.status(400).json({ error: `invalid ${k}` }); return;
    }
  }
  // A link end goes on one of a system's four sides.
  for (const k of ['sourceHandle', 'targetHandle'] as const) {
    if (k in updates && updates[k] !== null && !HANDLE_SIDES.has(updates[k] as string)) {
      res.status(400).json({ error: `invalid ${k}` }); return;
    }
  }
  // Flag colour goes into an inline CSS custom property on the edge, so require
  // a plain #rrggbb hex (rejecting anything that could smuggle other CSS).
  if ('flagColor' in updates) {
    const v = updates.flagColor;
    if (v !== null && (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v))) {
      res.status(400).json({ error: 'invalid flagColor' }); return;
    }
  }

  // The stored size should follow the hole type. When the wormhole type is set
  // without an explicit size — wormhole auto-detect and external API writes both
  // send `type` alone — derive the nominal size class from the type so a Q003 is
  // stored as 'small' instead of the 'large' insert-time default. An explicit
  // client size (e.g. a manual override) is always respected.
  if ('type' in updates && !('size' in updates)) {
    const derived = await whSizeForCode(updates.type as string | null);
    if (derived) updates.size = derived;
  }

  // When the wormhole type is (re)identified, stamp the current time bucket so
  // the stored status is right immediately — otherwise it stays stale until the
  // next hourly connLifetimeSweep and the right-click menu / scout list disagree
  // with the live edge label. Skip if the client already sent an explicit
  // timeStatus (a manual pick owns it).
  if ('type' in updates && !('timeStatus' in updates)) {
    try {
      const cur = await db.query<{ createdAt: Date; eolAt: Date | null; lifetimeExpiresAt: Date | null }>(
        `SELECT created_at AS "createdAt", eol_at AS "eolAt", lifetime_expires_at AS "lifetimeExpiresAt"
           FROM map_connections WHERE id = $1 AND map_id = $2`,
        [connectionId, mapId],
      );
      const row = cur.rows[0];
      if (row) {
        const expiry = effectiveExpiryMs({
          lifetimeExpiresAt: row.lifetimeExpiresAt,
          eolAt:             row.eolAt,
          whType:            updates.type as string | null,
          createdAt:         row.createdAt,
        });
        if (expiry != null) updates.timeStatus = lifeBucket(expiry - Date.now());
      }
    } catch { /* leave time_status as-is on any lookup failure */ }
  }

  // Keep broken_at in step with broken, so the removal sweep measures from when
  // the link actually broke. Restoring one clears the stamp, which also resets
  // its grace period if it breaks again later.
  if ('broken' in updates) {
    updates.brokenAt = updates.broken === true ? new Date().toISOString() : null;
  }
  // Restoring a link the sweep severed for age, one with no lifetime of its own:
  // it's still open, so it may be one of the 48h holes. Give it that full life,
  // or the next sweep would sever it again.
  if (updates.broken === false && !('lifetimeExpiresAt' in updates)) {
    const { rows: [cur] } = await db.query<{ whType: string | null; eolAt: Date | null; lifetimeExpiresAt: Date | null; createdAt: Date }>(
      `SELECT wh_type AS "whType", eol_at AS "eolAt", lifetime_expires_at AS "lifetimeExpiresAt", created_at AS "createdAt"
         FROM map_connections WHERE id = $1 AND map_id = $2`, [connectionId, mapId]);
    const typed = cur && effectiveExpiryMs({ ...cur, whType: 'type' in updates ? updates.type as string | null : cur.whType }) !== null;
    if (cur && !typed && Date.now() - cur.createdAt.getTime() > UNTYPED_SEVER_HOURS * 3_600_000) {
      updates.lifetimeExpiresAt = new Date(cur.createdAt.getTime() + MAX_WH_LIFETIME_HOURS * 3_600_000).toISOString();
    }
  }

  const sets: string[] = [];
  const vals: unknown[] = [];

  for (const [key, col] of Object.entries(colMap)) {
    if (key in updates) {
      sets.push(`${col} = $${vals.length + 1}`);
      vals.push(updates[key]);
    }
  }

  if (!sets.length) { res.status(400).json({ error: 'Nothing to update' }); return; }

  const revCheck = planRev != null ? ` AND COALESCE((roll_plan->>'rev')::int, 0) = $${vals.length + 3}` : '';
  const { rows: updatedConn } = await db.query<{ sourceId: string; targetId: string }>(
    `UPDATE map_connections SET ${sets.join(', ')} WHERE id = $${vals.length + 1} AND map_id = $${vals.length + 2}${revCheck}
     RETURNING source_id AS "sourceId", target_id AS "targetId"`,
    [...vals, connectionId, mapId, ...(planRev != null ? [planRev - 1] : [])],
  );
  if (planRev != null && !updatedConn.length) {
    // Someone saved the plan first: nothing was written. Send back what is
    // there now so the client can show it.
    const { rows: [current] } = await db.query(
      `SELECT roll_plan AS "rollPlan", COALESCE(mass_used, 0)::float8 AS "massUsed", mass_status AS "massStatus", broken
         FROM map_connections WHERE id = $1 AND map_id = $2`, [connectionId, mapId]);
    if (current) {
      res.status(409).json({ error: 'rollPlan changed', current });
      return;
    }
  }
  await touchMap(mapId);
  publishToMap(mapId, { type: 'connection.update', actor: req.get('x-client-id') ?? null, id: connectionId, updates });
  // What the caller asked to change — not the fields derived from it above, and
  // not the handles, which only re-route the line.
  const changed = Object.keys(req.body as Record<string, unknown>)
    .filter((k) => k in colMap && k !== 'sourceHandle' && k !== 'targetHandle');
  if (updatedConn.length && changed.length) {
    const values: Record<string, unknown> = {};
    for (const k of changed) if (AUDITED_CONNECTION_VALUES.has(k)) values[k] = updates[k];
    const { sourceId, targetId } = updatedConn[0];
    connectionLabel(mapId, sourceId, targetId)
      .then((label) => recordMapAudit(req, mapId, { action: 'connection.update', targetId: connectionId, subject: label, details: { fields: changed, values } }))
      .catch(console.error);
  }
  // A wormhole type was just filled in — e.g. sig auto-detect labelling a
  // manually-drawn connection once its hole is scanned. Re-check the broadcast;
  // it's deduped, so a connection already announced won't fire again.
  if (typeof updates.type === 'string' && updates.type.trim() !== '') {
    maybeBroadcastConnection(access, mapId, connectionId, req.session.characterName ?? null);
  }
  if (markedEol) {
    // For the in-app EOL notification, which the regular update can't drive:
    // the lifetime sweep re-buckets holes as they age, and that isn't news.
    publishToMap(mapId, { type: 'connection.eol', actor: req.get('x-client-id') ?? null, id: connectionId, timeStatus: updates.timeStatus });
    maybeBroadcastEol(access, mapId, connectionId, updates.timeStatus as string, req.session.characterName ?? null);
  }
  res.json({ ok: true });
});

mapsRouter.delete('/:mapId/connections/:connectionId', async (req, res) => {
  const { mapId, connectionId } = req.params;
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;
  // A real stargate is fixed in the game, so it is never removed.
  if (await isProtectedGate(mapId, connectionId)) {
    res.status(409).json({ error: PROTECTED_GATE_ERROR }); return;
  }
  // Keep a copy (with its jump log) so undo can put it back as it was.
  let removedConn: { sourceId: string; targetId: string }[] = [];
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if (UUID_RE.test(connectionId)) await trashConnection(client, mapId, connectionId, req.session.userId ?? null);
    ({ rows: removedConn } = await client.query<{ sourceId: string; targetId: string }>(
      `DELETE FROM map_connections WHERE id = $1 AND map_id = $2
       RETURNING source_id AS "sourceId", target_id AS "targetId"`,
      [connectionId, mapId],
    ));
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await touchMap(mapId);
  publishToMap(mapId, { type: 'connection.remove', actor: req.get('x-client-id') ?? null, id: connectionId });
  if (removedConn.length) {
    // The systems are still there, so the label reads as it did.
    connectionLabel(mapId, removedConn[0].sourceId, removedConn[0].targetId)
      .then((label) => recordMapAudit(req, mapId, { action: 'connection.remove', targetId: connectionId, subject: label }))
      .catch(console.error);
  }
  res.json({ ok: true });
});

// POST /api/maps/:mapId/connections/:connectionId/restore
// Undo of a connection delete, with its jump log. Only the pilot who deleted
// it, within the hour.
mapsRouter.post('/:mapId/connections/:connectionId/restore', async (req, res) => {
  const { mapId, connectionId } = req.params;
  const access = await requireMapWrite(res, mapId, req);
  if (!access) return;
  if (!UUID_RE.test(connectionId)) { res.status(404).json({ error: 'restore_unavailable' }); return; }
  const restored = await restoreConnection(mapId, connectionId, req.session.userId!);
  if (!restored) { res.status(404).json({ error: 'restore_unavailable' }); return; }
  const actor = req.get('x-client-id') ?? null;
  for (const connection of restored) publishToMap(mapId, { type: 'connection.add', actor, connection });
  if (restored.length) {
    await touchMap(mapId);
    const c = restored[0] as { sourceId: string; targetId: string };
    connectionLabel(mapId, c.sourceId, c.targetId)
      .then((label) => recordMapAudit(req, mapId, { action: 'connection.restore', targetId: connectionId, subject: label }))
      .catch(console.error);
  }
  res.json({ connections: restored });
});

// ── Connection jump log ─────────────────────────────────────────────────────────
// A passive, shared record of known ships that have physically jumped through a
// connection — intel for eyeballing the mass that's gone through. It NEVER
// mutates the connection's mass_used (that's the rolling calculator). Read is any
// map viewer; write is content-level (mirrors signatures) so a readonly / view-only
// share can't post. Ship name/class/base mass are resolved server-side from the
// SDE; the pilot identity is derived from the session (or one of the caller's own
// characters), never trusted from the body.

// Resolve the acting pilot's EVE character id + name. `actingCharId` (a users.id
// the client is following, e.g. a pinned alt) is honoured ONLY when it belongs to
// the caller's own account, so a jump can never be attributed to someone else's
// pilot; otherwise it falls back to the session character.
async function resolveActingPilot(
  sessionUserId: number, actingCharId: unknown,
): Promise<{ userId: number; characterId: number | null; characterName: string | null }> {
  const raw = Number(actingCharId);
  if (Number.isInteger(raw) && raw > 0 && raw !== sessionUserId) {
    const { rows } = await db.query<{ userId: number; characterId: number | null; characterName: string | null }>(
      `SELECT u.id AS "userId", character_id AS "characterId", character_name AS "characterName"
         FROM users u
        WHERE u.id = $1
          AND ( u.id = $2 OR u.owner_id = (SELECT owner_id FROM users WHERE id = $2) )`,
      [raw, sessionUserId],
    );
    if (rows.length) return rows[0];
  }
  const { rows } = await db.query<{ userId: number; characterId: number | null; characterName: string | null }>(
    `SELECT id AS "userId", character_id AS "characterId", character_name AS "characterName" FROM users WHERE id = $1`,
    [sessionUserId],
  );
  return rows[0] ?? { userId: sessionUserId, characterId: null, characterName: null };
}

mapsRouter.get('/:mapId/connections/:connectionId/jumps', async (req, res) => {
  const { mapId, connectionId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  if (!(await verifyConnectionInMap(res, connectionId, mapId))) return;
  res.json(await listConnectionJumps(connectionId));
});

mapsRouter.post('/:mapId/connections/:connectionId/jumps', async (req, res) => {
  const { mapId, connectionId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifyConnectionInMap(res, connectionId, mapId))) return;

  const body = req.body as {
    shipTypeId?: unknown; direction?: unknown; actingCharId?: unknown;
    fromEveSystemId?: unknown; toEveSystemId?: unknown; shipFromEsi?: unknown;
  };
  const posInt = (v: unknown): number | null =>
    Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null;
  let shipTypeId = posInt(body.shipTypeId);
  const direction: 'forward' | 'reverse' = body.direction === 'reverse' ? 'reverse' : 'forward';
  const pilot = await resolveActingPilot(req.session.userId!, body.actingCharId);
  // An alt seen crossing by the position poll, which has no ship: read it now,
  // once per crossing (ESI's own 5 s cache is shared with the ship panel).
  // Only ever one of the caller's own characters (resolveActingPilot).
  if (shipTypeId == null && body.shipFromEsi === true) {
    if (pilot.characterId != null) {
      shipTypeId = (await readEsiShip(pilot.userId, pilot.characterId).catch(() => null))?.typeId ?? null;
    }
    // No ship (docked, offline, no scope): nothing worth logging, as the
    // browser decides for its own pilot.
    if (shipTypeId == null) { res.status(204).end(); return; }
  }

  const jump = await recordConnectionJump({
    mapId, connectionId, direction,
    fromEveSystemId: posInt(body.fromEveSystemId), toEveSystemId: posInt(body.toEveSystemId),
    characterId: pilot.characterId, characterName: pilot.characterName, shipTypeId,
  });
  // Already logged by another tab: nothing new to tell anyone.
  if (!jump) { res.status(204).end(); return; }
  publishToMap(mapId, { type: 'jump.logged', actor: req.get('x-client-id') ?? null, connectionId, jump });
  res.status(201).json(jump);
});

// A tracked pilot crossed a link that isn't a wormhole (a gate, a jump
// bridge): nothing for the jump log, but the link is in use, which keeps it
// from expiring (services/gateExpiry.ts).
mapsRouter.post('/:mapId/connections/:connectionId/used', async (req, res) => {
  const { mapId, connectionId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifyConnectionInMap(res, connectionId, mapId))) return;
  await db.query(`UPDATE map_connections SET last_used_at = NOW() WHERE id = $1 AND map_id = $2`, [connectionId, mapId]);
  res.json({ ok: true });
});

// PATCH one logged crossing — currently just the hot/cold flag, set by a viewer
// who knows whether that pilot's prop was active. Content-level write.
mapsRouter.patch('/:mapId/connections/:connectionId/jumps/:jumpId', async (req, res) => {
  const { mapId, connectionId, jumpId } = req.params;
  if (!UUID_RE.test(jumpId)) { res.status(404).json({ error: 'Jump not found' }); return; }
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifyConnectionInMap(res, connectionId, mapId))) return;

  const hot = (req.body as { hot?: unknown }).hot;
  if (typeof hot !== 'boolean') { res.status(400).json({ error: 'hot must be a boolean' }); return; }
  const jump = await setConnectionJumpHot(jumpId, connectionId, mapId, hot);
  if (!jump) { res.status(404).json({ error: 'Jump not found' }); return; }
  publishToMap(mapId, { type: 'jump.updated', actor: req.get('x-client-id') ?? null, connectionId, jump });
  res.json(jump);
});

mapsRouter.delete('/:mapId/connections/:connectionId/jumps', async (req, res) => {
  const { mapId, connectionId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifyConnectionInMap(res, connectionId, mapId))) return;
  await clearConnectionJumps(connectionId, mapId);
  publishToMap(mapId, { type: 'jump.cleared', actor: req.get('x-client-id') ?? null, connectionId });
  res.json({ ok: true });
});

// ── Saved chains (routes) ──────────────────────────────────────────────────────
// A chain is a named, recorded path A..B through the map's own connections.
// Content-level permission (like signatures): it annotates the map, it doesn't
// mutate topology. The step arrays are stored verbatim and validated against the
// live map when rendered, so a removed hop is flagged rather than re-routed.

const routeSelect =
  `SELECT id, name, system_ids AS "systemIds", connection_ids AS "connectionIds",
          created_at AS "createdAt", updated_at AS "updatedAt"
     FROM map_routes`;

mapsRouter.post('/:mapId/routes', async (req, res) => {
  const { mapId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  const { id, name = '', systemIds = [], connectionIds = [] } = req.body as {
    id?: string; name?: string; systemIds?: string[]; connectionIds?: string[];
  };
  if (!id || !Array.isArray(systemIds) || systemIds.length < 2) {
    res.status(400).json({ error: 'A chain needs an id and at least two systems' });
    return;
  }
  const me = authUser(req);
  // New chains append to the bottom of the list (next sort_order for the map).
  const ins = await db.query(
    `INSERT INTO map_routes (id, map_id, name, system_ids, connection_ids, created_by_user_id, sort_order)
     SELECT $1,$2,$3,$4,$5,$6, COALESCE(MAX(sort_order) + 1, 0) FROM map_routes WHERE map_id = $2
     ON CONFLICT (id) DO NOTHING`,
    [id, mapId, name, systemIds, connectionIds ?? [], me.userId],
  );
  await touchMap(mapId);
  // Only a genuinely new row broadcasts — a retried POST hits ON CONFLICT DO
  // NOTHING (rowCount 0), so we don't double-post the same chain to Discord.
  const inserted = (ins.rowCount ?? 0) > 0;
  db.query(`${routeSelect} WHERE id = $1 AND map_id = $2`, [id, mapId])
    .then(({ rows }) => {
      const route = rows[0] as { name: string; systemIds: string[]; connectionIds: string[] } | undefined;
      if (!route) return;
      publishToMap(mapId, { type: 'route.add', actor: req.get('x-client-id') ?? null, route });
      // Notify Discord that a chain was saved (corp/alliance maps only; gated by
      // the org's settings). Best-effort — never blocks or fails the save.
      if (inserted) dispatchChainSaved(access, mapId, route, req.session.characterName ?? null);
      if (inserted) {
        return chainLabel(mapId, route.name, route.systemIds)
          .then((label) => recordMapAudit(req, mapId, { action: 'chain.add', targetId: id, subject: label }));
      }
    }).catch(console.error);
  res.status(201).json({ ok: true });
});

mapsRouter.patch('/:mapId/routes/:routeId', async (req, res) => {
  const { mapId, routeId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  const colMap: Record<string, string> = {
    name: 'name', systemIds: 'system_ids', connectionIds: 'connection_ids',
  };
  const updates = req.body as Record<string, unknown>;
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [key, col] of Object.entries(colMap)) {
    if (key in updates) { sets.push(`${col} = $${vals.length + 1}`); vals.push(updates[key]); }
  }
  if (!sets.length) { res.status(400).json({ error: 'Nothing to update' }); return; }
  const { rows: updatedRoute } = await db.query<{ name: string; systemIds: string[] }>(
    `UPDATE map_routes SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length + 1} AND map_id = $${vals.length + 2}
     RETURNING name, system_ids AS "systemIds"`,
    [...vals, routeId, mapId],
  );
  await touchMap(mapId);
  publishToMap(mapId, { type: 'route.update', actor: req.get('x-client-id') ?? null, id: routeId, updates });
  if (updatedRoute.length) {
    chainLabel(mapId, updatedRoute[0].name, updatedRoute[0].systemIds)
      .then((label) => recordMapAudit(req, mapId, { action: 'chain.update', targetId: routeId, subject: label, details: { fields: Object.keys(updates).filter((k) => k in colMap) } }))
      .catch(console.error);
  }
  res.json({ ok: true });
});

// Persist a drag-and-drop reorder of the chains list. Writes sort_order = the
// position in `orderedIds` for every chain that belongs to the map; ids not in
// the map are ignored, ids omitted keep their old sort_order (harmless tie).
mapsRouter.put('/:mapId/routes/order', async (req, res) => {
  const { mapId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  const { orderedIds } = req.body as { orderedIds?: string[] };
  if (!Array.isArray(orderedIds) || !orderedIds.length) {
    res.status(400).json({ error: 'orderedIds must be a non-empty array' });
    return;
  }
  await db.query(
    `UPDATE map_routes AS r
        SET sort_order = o.ord - 1, updated_at = NOW()
       FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ord)
      WHERE r.id = o.id AND r.map_id = $2`,
    [orderedIds, mapId],
  );
  await touchMap(mapId);
  publishToMap(mapId, { type: 'route.reorder', actor: req.get('x-client-id') ?? null, orderedIds });
  res.json({ ok: true });
});

mapsRouter.delete('/:mapId/routes/:routeId', async (req, res) => {
  const { mapId, routeId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  const { rows: removedRoute } = await db.query<{ name: string; systemIds: string[] }>(
    `DELETE FROM map_routes WHERE id = $1 AND map_id = $2 RETURNING name, system_ids AS "systemIds"`,
    [routeId, mapId],
  );
  await touchMap(mapId);
  publishToMap(mapId, { type: 'route.remove', actor: req.get('x-client-id') ?? null, id: routeId });
  if (removedRoute.length) {
    chainLabel(mapId, removedRoute[0].name, removedRoute[0].systemIds)
      .then((label) => recordMapAudit(req, mapId, { action: 'chain.remove', targetId: routeId, subject: label }))
      .catch(console.error);
  }
  res.json({ ok: true });
});

// ── Signatures ────────────────────────────────────────────────────────────────

mapsRouter.get('/:mapId/systems/:systemId/signatures', async (req, res) => {
  const { mapId, systemId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  res.json(await loadSystemSignatures(systemId));
});

mapsRouter.post('/:mapId/systems/:systemId/signatures', async (req, res) => {
  const { mapId, systemId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  const { sigId = '', sigType = 'unknown', name = '', notes = '', whType = '', whLeadsTo = '', ghostType = '', massStatus = '', timeStatus = '' } = req.body as Record<string, string>;
  // Read separately so widening the cast doesn't make every field nullable.
  const scoutConnectionId = (req.body as { scoutConnectionId?: unknown }).scoutConnectionId;
  const me = authUser(req);
  const { row, inserted } = await createSignature(
    mapId, systemId, { sigId, sigType, name, notes, whType, whLeadsTo, ghostType, massStatus, timeStatus,
      scoutConnectionId: typeof scoutConnectionId === 'string' && scoutConnectionId ? scoutConnectionId : null },
    { userId: me.userId, clientId: req.get('x-client-id') ?? null, audit: auditActor(req) },
  );
  // A K162 copied from the Thera/Turnur feed is bookkeeping, not a sighting:
  // the hole was already on a public listing and the pilot is looking at the
  // row as they press the button. Half of a bulk copy is K162 by definition
  // (every hole is K162 at one end), so dispatching here would fire a notice
  // per connection. Suppressed on provenance, like the other bulk writes.
  // A create that landed on an existing row (someone else pasted it first) is
  // not a new K162 sighting -- that notice, if any, went out with the first.
  if (inserted && !fromScoutFeed(scoutConnectionId) && (whType ?? '').toUpperCase() === 'K162') {
    dispatchK162(access, row.id, systemId, me.characterName);
  }
  res.status(inserted ? 201 : 200).json(row);
});

mapsRouter.patch('/:mapId/systems/:systemId/signatures/:sigId', async (req, res) => {
  const { mapId, systemId, sigId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;

  const updates = req.body as Record<string, unknown>;
  const me = authUser(req);
  let result;
  try {
    result = await updateSignature(
      mapId, systemId, sigId, updates, { userId: me.userId, clientId: req.get('x-client-id') ?? null, audit: auditActor(req) },
    );
  } catch (err) {
    if (err instanceof DuplicateSignatureError) { res.status(409).json({ error: 'duplicate_sig', message: err.message }); return; }
    throw err;
  }
  const { dispatchK162: shouldDispatch, flushK162: shouldFlush } = result;
  // Discord notice fires once on a transition into K162; flush any pending
  // notice the moment the leads-to is known. (Both decided inside updateSignature.)
  // See the POST above for why a feed-sourced K162 does not notify. A flush
  // still runs: it only releases a notice an earlier, human K162 already
  // queued, and that one is worth sending once its destination is known.
  if (shouldDispatch && !fromScoutFeed(updates.scoutConnectionId)) {
    dispatchK162(access, sigId, systemId, me.characterName);
  }
  if (shouldFlush) flushK162(sigId);
  res.json({ ok: true });
});

// An overwrite paste's full scan of a system: removes the sigs that aren't in
// it from the same system on the maps that sync with this one (this map's own
// are removed by the client, after its grace period). Body: { sigIds }.
// A paste that still lists these signatures: they're still there, so their
// "not seen for N days" clock (sigAgeSweep) starts again. Only the clock moves.
mapsRouter.post('/:mapId/systems/:systemId/signatures/seen', async (req, res) => {
  const { mapId, systemId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  const raw = (req.body as { sigIds?: unknown }).sigIds;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 500 || !raw.every((s) => typeof s === 'string' && s.length <= 16)) {
    res.status(400).json({ error: 'sigIds must be a non-empty list of scan ids' });
    return;
  }
  const { rowCount } = await db.query(
    `UPDATE map_signatures SET updated_at = NOW()
      WHERE system_id = $1 AND sig_id <> '' AND UPPER(sig_id) = ANY($2::text[])`,
    [systemId, (raw as string[]).map((s) => s.toUpperCase())]);
  res.json({ seen: rowCount ?? 0 });
});

mapsRouter.post('/:mapId/systems/:systemId/signatures/scan', async (req, res) => {
  const { mapId, systemId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  const raw = (req.body as { sigIds?: unknown }).sigIds;
  // A system has a few dozen sigs at most; anything far past that isn't a scan.
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 500 || !raw.every((s) => typeof s === 'string')) {
    res.status(400).json({ error: 'sigIds must be a non-empty list of scan ids' });
    return;
  }
  const removed = await removeUnscannedOnSyncedMaps(mapId, systemId, raw as string[], authUser(req).userId);
  res.json({ removed });
});

mapsRouter.delete('/:mapId/systems/:systemId/signatures/:sigId', async (req, res) => {
  const { mapId, systemId, sigId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  await deleteSignature(mapId, systemId, sigId, { userId: authUser(req).userId, clientId: req.get('x-client-id') ?? null, audit: auditActor(req) });
  res.json({ ok: true });
});

// Lightweight map-wide index of scanned signatures, so the client can match
// content anywhere in the chain without opening every system's sig pane —
// powers the watchlist (wh_type matching) and the content filter (sig type +
// name). Returns only the (systemId, sigType, name, whType) tuple per sig.
// Clean up after the Thera/Turnur copy button: drop the rows it wrote for
// holes the feed no longer lists, and sever the connections behind them.
//
// Server-side on purpose. It reads the feed itself rather than taking a list
// of live ids from the caller, so a stale or doctored client cannot talk the
// server into deleting a chain.
mapsRouter.post('/:mapId/scout-cleanup', async (req, res) => {
  const { mapId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;

  const hub = String((req.body as { hub?: unknown }).hub ?? '');
  if (hub !== 'Thera' && hub !== 'Turnur') {
    res.status(400).json({ error: 'hub must be Thera or Turnur' });
    return;
  }

  const live = (await getScoutConnections())
    .filter((c) => c.outSystemName === hub)
    .map((c) => c.id);

  // Anything still listed had its clock reset by the copy itself; this covers
  // rows on systems the copy skipped this time round.
  await db.query(
    `UPDATE map_signatures s SET scout_last_seen = NOW()
       FROM map_systems ms
      WHERE s.system_id = ms.id AND ms.map_id = $1
        AND s.scout_connection_id = ANY($2::text[])`,
    [mapId, live],
  );

  // Delete only rows that are ALL of: ours to begin with, absent from the
  // feed, absent for long enough that a glitchy read cannot be the cause, and
  // untouched since we wrote them.
  //
  // "Untouched" is name and notes still empty and the type still wormhole --
  // the fields a person fills in. It is deliberately conservative: a row
  // somebody has annotated stays, even if its hole really is gone, because
  // leaving a dead hole on a map costs a scout one delete and removing a live
  // note costs them work they cannot get back.
  const { rows: removed } = await db.query<{ id: string; scout_connection_id: string }>(
    `DELETE FROM map_signatures s
       USING map_systems ms
      WHERE s.system_id = ms.id AND ms.map_id = $1
        AND s.scout_connection_id IS NOT NULL
        AND NOT (s.scout_connection_id = ANY($2::text[]))
        AND s.scout_last_seen < NOW() - ($3 || ' minutes')::interval
        AND s.name = '' AND s.notes = '' AND s.sig_type = 'wormhole'
      RETURNING s.id, s.scout_connection_id`,
    [mapId, live, SCOUT_GRACE_MINUTES],
  );

  // The connection is severed, not deleted -- same treatment any wormhole gets
  // when its backing signature goes, so a collapsed Thera exit reads like a
  // collapsed hole rather than vanishing out of the chain.
  const goneIds = [...new Set(removed.map((r) => r.scout_connection_id))];
  const { rowCount: broken } = goneIds.length === 0
    ? { rowCount: 0 }
    : await db.query(
        `UPDATE map_connections SET broken = TRUE
          WHERE map_id = $1 AND scout_connection_id = ANY($2::text[]) AND broken = FALSE`,
        [mapId, goneIds],
      );

  if (removed.length > 0 || (broken ?? 0) > 0) {
    await touchMap(mapId);
    publishToMap(mapId, { type: 'map.resync', actor: req.get('x-client-id') ?? null });
    recordMapAudit(req, mapId, {
      action: 'map.scoutCleanup', subject: hub,
      details: { values: { signatures: removed.length, connections: broken ?? 0 } },
    });
  }
  res.json({ removed: removed.length, broken: broken ?? 0 });
});

mapsRouter.get('/:mapId/signatures', async (req, res) => {
  const { mapId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  const { rows } = await db.query(
    `SELECT s.id, s.sig_id AS "sigId", s.system_id AS "systemId", s.sig_type AS "sigType",
            s.name, s.wh_type AS "whType", s.wh_leads_to AS "whLeadsTo",
            s.updated_at AS "updatedAt"
     FROM map_signatures s
     JOIN map_systems ms ON ms.id = s.system_id
     WHERE ms.map_id = $1`,
    [mapId],
  );
  res.json(rows);
});

// Map-wide index of scanned anomalies (systemId, anomType, name) for the
// content filter — the anomaly counterpart of the bulk /signatures route.
mapsRouter.get('/:mapId/anomalies', async (req, res) => {
  const { mapId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  const { rows } = await db.query(
    `SELECT a.system_id AS "systemId", a.anom_type AS "anomType", a.name, a.updated_at AS "updatedAt"
     FROM map_anomalies a
     JOIN map_systems ms ON ms.id = a.system_id
     WHERE ms.map_id = $1`,
    [mapId],
  );
  res.json(rows);
});

// ── Anomalies ─────────────────────────────────────────────────────────────────
// Cosmic anomalies pasted from the probe scanner. Same shape as the signature
// routes but simpler: no wormhole type / leads-to, no K162 dispatch, no ghost
// site recording, and they don't back map connections.

mapsRouter.get('/:mapId/systems/:systemId/anomalies', async (req, res) => {
  const { mapId, systemId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  res.json(await loadSystemAnomalies(systemId));
});

mapsRouter.post('/:mapId/systems/:systemId/anomalies', async (req, res) => {
  const { mapId, systemId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  const { anomId = '', anomType = 'unknown', name = '', notes = '' } = req.body as Record<string, string>;
  const row = await createAnomaly(mapId, systemId, { anomId, anomType, name, notes },
    { userId: authUser(req).userId, clientId: req.get('x-client-id') ?? null, audit: auditActor(req) });
  res.status(201).json(row);
});

mapsRouter.patch('/:mapId/systems/:systemId/anomalies/:anomId', async (req, res) => {
  const { mapId, systemId, anomId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;

  const updates = req.body as Record<string, unknown>;
  await updateAnomaly(mapId, systemId, anomId, updates,
    { userId: authUser(req).userId, clientId: req.get('x-client-id') ?? null, audit: auditActor(req) });
  res.json({ ok: true });
});

mapsRouter.delete('/:mapId/systems/:systemId/anomalies/:anomId', async (req, res) => {
  const { mapId, systemId, anomId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  await deleteAnomaly(mapId, systemId, anomId, { userId: authUser(req).userId, clientId: req.get('x-client-id') ?? null, audit: auditActor(req) });
  res.json({ ok: true });
});

// ── Structures (manual player structures) ─────────────────────────────────────

mapsRouter.get('/:mapId/systems/:systemId/structures', async (req, res) => {
  const { mapId, systemId } = req.params;
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return; }
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  res.json(await loadSystemStructures(systemId));
});

mapsRouter.post('/:mapId/systems/:systemId/structures', async (req, res) => {
  const { mapId, systemId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  const { name = '', structureType = 'unknown', ownerCorp = '', notes = '', eveId = null } = req.body as Record<string, string>;
  const eveIdNum = eveId ? Number(eveId) : null;
  const me = authUser(req);

  // Block briefly on ESI to resolve the owner corp when an eve_id is
  // supplied. If the call fails (private structure / missing scope /
  // bad ID) we just leave owner_corp_id NULL — the row still goes in.
  const ownerCorpId = eveIdNum ? await resolveStructureOwnerCorp(me.userId, eveIdNum) : null;

  const row = await createStructure(mapId, systemId,
    { name, structureType, ownerCorp, notes, eveId: eveIdNum, ownerCorpId },
    { userId: me.userId, clientId: req.get('x-client-id') ?? null, audit: auditActor(req) });
  res.status(201).json(row);
});

mapsRouter.patch('/:mapId/systems/:systemId/structures/:structureId', async (req, res) => {
  const { mapId, systemId, structureId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;

  const updates = req.body as Record<string, unknown>;
  await updateStructure(mapId, systemId, structureId, updates,
    { userId: authUser(req).userId, clientId: req.get('x-client-id') ?? null, audit: auditActor(req) });
  res.json({ ok: true });
});

mapsRouter.delete('/:mapId/systems/:systemId/structures/:structureId', async (req, res) => {
  const { mapId, systemId, structureId } = req.params;
  const access = await requireMapContentWrite(res, mapId, req);
  if (!access) return;
  if (!(await verifySystemInMap(res, systemId, mapId))) return;
  await deleteStructure(mapId, systemId, structureId, { userId: authUser(req).userId, clientId: req.get('x-client-id') ?? null, audit: auditActor(req) });
  res.json({ ok: true });
});

// ── Share links ───────────────────────────────────────────────────────────────

// Sharing has stricter permissions than editing. Anyone with edit access can
// modify a corp map, but only an admin can hand out a public read-only link.
// Personal maps still belong to their owner — only they can share.
async function requireShareAdmin(res: Response, mapId: string, req: Request): Promise<MapMeta | null> {
  return requireMapAdmin(res, mapId, req, 'share');
}

// The map's administrators: its owner for a personal map, the corp admins for a
// corp map, the alliance admins for an alliance map. Shared with sharing and the
// audit log, which both answer to the same people.
/** Who may share or delete a map, mint its public link and read its audit
 *  log: the owner of a personal map, an admin OF THAT CORP for a corp map, an
 *  alliance admin OF THAT ALLIANCE for an alliance map; never someone it was
 *  shared with. (CORP_MAP_SHARED / ALLIANCE_MAP_SHARED let other orgs SEE
 *  each other's maps, not run them.) */
function canManageMap(access: MapMeta, req: Request): boolean {
  return manageRefusal(access, req, 'manage') === null;
}

/** Why the caller can't manage this map (see canManageMap), or null if they can. */
function manageRefusal(access: MapMeta, req: Request, verb: string): string | null {
  if (access.accessKind === 'shared') return `Only the map's own owner or admins can ${verb} this map`;
  const role = req.session.role ?? 'readonly';
  const isCorpMap = access.corpId !== null
    && ((config.corpMode && config.corpIds.includes(access.corpId)) || config.allianceMode);
  const isAllianceMap = config.allianceMode
    && access.allianceId !== null
    && config.allianceIds.includes(access.allianceId);
  if (isAllianceMap) {
    return isAllianceAdmin(role) && access.allianceId === (req.session.userAllianceId ?? null)
      ? null : `Only an admin of this alliance can ${verb} an alliance map`;
  }
  if (isCorpMap) {
    return isAdmin(role) && access.corpId === (req.session.userCorpId ?? null)
      ? null : `Only an admin of this corp can ${verb} a corp map`;
  }
  // Ownership is decided ONCE, in getMapAccess, which treats every character
  // on an account as the owner of that account's maps.
  return access.accessKind === 'owner' ? null : `Only the owner can ${verb} this map`;
}

async function requireMapAdmin(
  res: Response, mapId: string, req: Request, purpose: 'share' | 'audit',
): Promise<MapMeta | null> {
  const access = await getMapAccess(mapId, req);
  if (!access) { res.status(404).json({ error: 'Map not found' }); return null; }
  const verb = purpose === 'share' ? 'share' : 'view the audit log of';
  const refusal = manageRefusal(access, req, verb);
  if (refusal) { res.status(403).json({ error: refusal }); return null; }
  return access;
}

// GET /api/maps/:mapId/audit — the map's audit log, newest first. Pages with
// ?before=<entry id>; ?kind=system|connection|signature|anomaly|structure|chain|map|share
// narrows it to one kind of change.
const AUDIT_KINDS = new Set(['system', 'connection', 'signature', 'anomaly', 'structure', 'chain', 'map', 'share']);
const AUDIT_PAGE = 100;

mapsRouter.get('/:mapId/audit', async (req, res) => {
  const { mapId } = req.params;
  if (!(await requireMapAdmin(res, mapId, req, 'audit'))) return;

  const before = Number(req.query.before);
  const kind   = typeof req.query.kind === 'string' && AUDIT_KINDS.has(req.query.kind) ? req.query.kind : null;
  const { rows } = await db.query(
    `SELECT id::text AS id, created_at AS "createdAt", action, subject, details,
            character_id::float8 AS "characterId", character_name AS "characterName", via_api AS "viaApi"
       FROM map_audit
      WHERE map_id = $1
        AND ($2::bigint IS NULL OR id < $2)
        AND ($3::text   IS NULL OR action LIKE $3 || '.%')
      ORDER BY map_audit.id DESC   -- the table's bigint, not the text alias
      LIMIT $4`,
    [mapId, Number.isSafeInteger(before) && before > 0 ? before : null, kind, AUDIT_PAGE + 1],
  );
  res.json({
    entries:   rows.slice(0, AUDIT_PAGE),
    more:      rows.length > AUDIT_PAGE,
    retentionDays: MAP_AUDIT_RETENTION_DAYS,
  });
});

// Allowed expiry windows for share links (in hours). Anything outside
// the allowlist falls back to the default — a user can't extend a link
// indefinitely by passing 99999. 0 is "Never": the link lasts until revoked
// (or replaced by a new one), the owner's explicit choice.
const SHARE_EXPIRY_HOURS_ALLOWED = new Set([0, 1, 12, 24, 72, 168]);
const SHARE_EXPIRY_DEFAULT_HOURS = 24;

// POST /api/maps/:mapId/share
// Generates a fresh share token (or replaces an existing one). One token
// per map by design — regenerate to rotate. Returns the full share URL
// ready to copy to clipboard.
//
// Body: { includeSigs?, includeBridges?, includeNotes?, includeStructures?, expiryHours? }
//   includeSigs       — return sigs per system. Sigs are intel.
//   includeBridges    — return connections typed 'jumpgate' (player JBs).
//   includeNotes      — return system notes. Often intel.
//   includeStructures — return structures pane data. Always intel.
//   expiryHours       — link lifetime; must be in SHARE_EXPIRY_HOURS_ALLOWED.
// All booleans default to FALSE so a freshly-issued link starts neutral.
mapsRouter.post('/:mapId/share', async (req, res) => {
  const { mapId } = req.params;
  if (!(await requireShareAdmin(res, mapId, req))) return;

  const includeSigs       = req.body?.includeSigs       === true;
  const includeBridges    = req.body?.includeBridges    === true;
  const includeNotes      = req.body?.includeNotes      === true;
  const includeStructures = req.body?.includeStructures === true;
  const requestedHours    = Number(req.body?.expiryHours);
  const expiryHours       = SHARE_EXPIRY_HOURS_ALLOWED.has(requestedHours)
    ? requestedHours
    : SHARE_EXPIRY_DEFAULT_HOURS;

  const token = crypto.randomUUID();
  // make_interval lets us parameterise the duration safely — interpolating
  // the integer into the SQL string would otherwise be the only option,
  // since INTERVAL literals can't take a placeholder directly.
  const noExpiry = expiryHours === 0;
  const { rows } = await db.query<{ expiresAt: string | null }>(
    `UPDATE maps
        SET share_token              = $1,
            share_expires_at         = CASE WHEN $8::bool THEN NULL ELSE NOW() + make_interval(hours => $5) END,
            share_no_expiry          = $8,
            share_include_sigs       = $3,
            share_include_bridges    = $4,
            share_include_notes      = $6,
            share_include_structures = $7
      WHERE id = $2
      RETURNING share_expires_at AS "expiresAt"`,
    [token, mapId, includeSigs, includeBridges, expiryHours, includeNotes, includeStructures, noExpiry],
  );
  recordMapAudit(req, mapId, {
    action: 'share.link.create', targetId: mapId,
    details: { values: { expiryHours, includeSigs, includeBridges, includeNotes, includeStructures } },
  });
  const origin = (process.env.FRONTEND_URL ?? '').replace(/\/+$/, '');
  res.json({
    token,
    url:               `${origin}/#/share/${token}`,
    expiresAt:         rows[0]?.expiresAt ?? null,
    noExpiry,
    includeSigs,
    includeBridges,
    includeNotes,
    includeStructures,
    expiryHours,
  });
});

// PATCH /api/maps/:mapId/share
// Update an existing share link's options without regenerating the token.
// Body accepts any subset of: includeSigs, includeBridges, includeNotes,
// includeStructures. Only fields that are present are applied. No-op
// when there isn't an active token. Expiry is *not* PATCHable — extend
// requires revoke + regenerate so a leaked URL can't be quietly extended.
mapsRouter.patch('/:mapId/share', async (req, res) => {
  const { mapId } = req.params;
  if (!(await requireShareAdmin(res, mapId, req))) return;

  const COLS: Record<string, string> = {
    includeSigs:       'share_include_sigs',
    includeBridges:    'share_include_bridges',
    includeNotes:      'share_include_notes',
    includeStructures: 'share_include_structures',
  };
  const sets: string[] = [];
  const values: unknown[] = [mapId];
  for (const [key, col] of Object.entries(COLS)) {
    if (typeof req.body?.[key] === 'boolean') {
      values.push(req.body[key]);
      sets.push(`${col} = $${values.length}`);
    }
  }
  if (sets.length === 0) { res.json({ ok: true }); return; }

  const { rowCount: linkUpdated } = await db.query(
    `UPDATE maps SET ${sets.join(', ')} WHERE id = $1 AND share_token IS NOT NULL`,
    values,
  );
  if (linkUpdated) {
    const changed = Object.keys(COLS).filter((k) => typeof req.body?.[k] === 'boolean');
    recordMapAudit(req, mapId, {
      action: 'share.link.update', targetId: mapId,
      details: { fields: changed, values: Object.fromEntries(changed.map((k) => [k, req.body[k]])) },
    });
  }
  res.json({ ok: true });
});

// DELETE /api/maps/:mapId/share
mapsRouter.delete('/:mapId/share', async (req, res) => {
  const { mapId } = req.params;
  if (!(await requireShareAdmin(res, mapId, req))) return;
  const { rowCount: revoked } = await db.query(
    `UPDATE maps SET share_token = NULL, share_expires_at = NULL, share_no_expiry = FALSE WHERE id = $1 AND share_token IS NOT NULL`,
    [mapId],
  );
  if (revoked) recordMapAudit(req, mapId, { action: 'share.link.revoke', targetId: mapId });
  res.json({ ok: true });
});

// ── Per-user / per-corp share grants ──────────────────────────────────────────
//
// Separate from the public share-link feature above: these grants give
// edit access to a specific EVE character or to every member of a specific
// corp. Personal maps only — corp maps are by definition already shared
// via corp membership.

const MAX_SHARES_PER_MAP = 50;

// GET /api/maps/:mapId/shares — list current grants. Personal maps: owner only;
// corp/alliance maps: an admin / alliance-admin of the owning org (requireShareAdmin).
// Returns the EVE id, target kind, edit flag, when it was granted, and a resolved
// human-readable name so the picker UI doesn't have to fan out to ESI.
mapsRouter.get('/:mapId/shares', async (req, res) => {
  const { mapId } = req.params;
  const access = await requireShareAdmin(res, mapId, req);
  if (!access) return;

  const { rows } = await db.query<{
    id: string;
    targetCharacterId: number | null;
    targetCorpId:      number | null;
    targetAllianceId:  number | null;
    canWrite:          boolean;
    createdAt:         string;
  }>(
    `SELECT id,
            target_character_id AS "targetCharacterId",
            target_corp_id      AS "targetCorpId",
            target_alliance_id  AS "targetAllianceId",
            can_write           AS "canWrite",
            created_at          AS "createdAt"
       FROM map_shares
      WHERE map_id = $1
      ORDER BY created_at`,
    [mapId],
  );

  // Resolve all referenced EVE ids in a single batched call.
  const ids = rows.flatMap((r) => [r.targetCharacterId, r.targetCorpId, r.targetAllianceId])
    .filter((x): x is number => x != null);
  const names = await resolveEntityNames(ids);

  // How many accounts have taken this map off their own list. Only meaningful
  // for an org grant — a personal one is left by deleting the grant, so there
  // would be no row here to count. Reported so the owner can tell "nobody is
  // using this" from "nobody can see it".
  const { rows: outRows } = await db.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM map_share_optouts WHERE map_id = $1`, [mapId],
  );
  const optedOut = Number(outRows[0]?.n ?? 0);

  res.json({
    optedOut,
    shares: rows.map((r) => {
      const kind = r.targetCharacterId != null ? 'character' : r.targetCorpId != null ? 'corp' : 'alliance';
      const targetId = (r.targetCharacterId ?? r.targetCorpId ?? r.targetAllianceId)!;
      return { id: r.id, kind, targetId, name: names.get(targetId)?.name ?? null, canWrite: r.canWrite, createdAt: r.createdAt };
    }),
  });
});

// POST /api/maps/:mapId/shares — grant create. Personal maps: owner only;
// corp/alliance maps: an admin / alliance-admin of the owning org.
// Body: { kind: 'character' | 'corp' | 'alliance', targetId: number, canWrite?: boolean, alsoGrantLogin?: boolean }
// Returns the resolved name + canonical row so the client can show it
// immediately without re-fetching the whole list.
mapsRouter.post('/:mapId/shares', async (req, res) => {
  const { mapId } = req.params;
  const access = await requireShareAdmin(res, mapId, req);
  if (!access) return;

  const { kind, targetId, alsoGrantLogin, canWrite } = req.body as { kind?: unknown; targetId?: unknown; alsoGrantLogin?: unknown; canWrite?: unknown };
  // Default to edit (true) when unspecified, matching the historical share
  // behaviour for personal maps; the UI sends an explicit boolean.
  const grantCanWrite = canWrite === undefined ? true : canWrite === true;
  if (kind !== 'character' && kind !== 'corp' && kind !== 'alliance') {
    res.status(400).json({ error: 'kind must be "character", "corp", or "alliance"' });
    return;
  }
  const idNum = Number(targetId);
  if (!Number.isInteger(idNum) || idNum <= 0 || idNum > 2_147_483_647) {
    res.status(400).json({ error: 'targetId must be a positive integer' });
    return;
  }
  // Any install may share with an alliance: a pilot's alliance is read at
  // login on every install, and access checks match it (getMapAccess). Only
  // the login allow-list keeps alliance grants to corp/alliance installs.

  // Self-share guard: owner can't grant their own character access (they
  // already have it). Cheap because we already loaded their character_id
  // shape in getMapAccess implicitly — but cheaper to just compare the
  // user_id we have on `access`.
  if (kind === 'character') {
    const { rows } = await db.query<{ characterId: number }>(
      `SELECT character_id AS "characterId" FROM users WHERE id = $1`,
      [req.session.userId],
    );
    if (rows[0]?.characterId === idNum) {
      res.status(400).json({ error: 'You already have access to this map' });
      return;
    }
  }

  // Positive-standing prerequisite (design 4.0): a restricted deployment may
  // only share with a CORP/ALLIANCE it holds at positive standing. Individual
  // characters are exempt (a deliberate 1:1 grant). Solo/unrestricted installs
  // have no standings to check, so the gate is skipped there too.
  if (config.restrictedMode && requiresPositiveStanding(kind) && !(await standingPermitsTarget(kind, idNum))) {
    res.status(403).json({
      error: 'standing_not_positive',
      message: 'Your deployment does not hold this entity at positive standing (contacts must be synced and standing must be > 0).',
    });
    return;
  }

  // Granting login access widens the deployment's login allow-list. corp/alliance
  // targets are validated by the positive-standing gate above; an individual
  // CHARACTER grant has no such gate (requiresPositiveStanding is false for
  // characters), so restrict it to admins — matching the admin-only allow-list
  // endpoint. Without this, any member (even readonly) could self-admit an
  // arbitrary character into a restricted deployment via a map share.
  if (alsoGrantLogin === true && config.restrictedMode && kind === 'character'
      && !isAdmin(req.session.role ?? 'readonly')) {
    res.status(403).json({
      error: 'forbidden',
      message: 'Only an admin can grant login access to an individual character.',
    });
    return;
  }

  // Enforce a hard ceiling so a runaway client can't pile thousands of
  // grants onto one map.
  const { rowCount: existing } = await db.query(
    `SELECT 1 FROM map_shares WHERE map_id = $1`,
    [mapId],
  );
  if ((existing ?? 0) >= MAX_SHARES_PER_MAP) {
    res.status(403).json({ error: `Maximum shares per map reached (${MAX_SHARES_PER_MAP})` });
    return;
  }

  // Target column by kind — a fixed whitelist keyed by the validated `kind`,
  // so this is not user-controlled SQL.
  const targetCol = { character: 'target_character_id', corp: 'target_corp_id', alliance: 'target_alliance_id' }[kind];

  try {
    const { rows } = await db.query<{ id: string; createdAt: string }>(
      `INSERT INTO map_shares (map_id, ${targetCol}, granted_by_user_id, can_write)
            VALUES ($1, $2, $3, $4)
         RETURNING id, created_at AS "createdAt"`,
      [mapId, idNum, req.session.userId, grantCanWrite],
    );

    // Optionally admit the target to log in too (design Phase 2). The
    // positive-standing gate above already validated it. Insert an access_grants
    // row (source='share'); idempotent, and it never overrides an env/admin row.
    let loginGranted = false;
    if (alsoGrantLogin === true && config.restrictedMode) {
      const ins = await db.query(
        `INSERT INTO access_grants (kind, eve_id, source, note, added_by_user)
              VALUES ($1, $2, 'share', 'Added via map share', $3)
         ON CONFLICT (kind, eve_id) DO NOTHING`,
        [kind, idNum, req.session.userId],
      );
      loginGranted = (ins.rowCount ?? 0) > 0;
    }

    // Best-effort name resolve so the client can render immediately.
    const names = await resolveEntityNames([idNum]);
    recordMapAudit(req, mapId, {
      action: 'share.add', targetId: rows[0].id, subject: names.get(idNum)?.name ?? String(idNum),
      details: { values: { kind, canWrite: grantCanWrite } },
    });
    res.status(201).json({
      id:        rows[0].id,
      kind,
      targetId:  idNum,
      name:      names.get(idNum)?.name ?? null,
      canWrite:  grantCanWrite,
      createdAt: rows[0].createdAt,
      loginGranted,
    });
  } catch (err) {
    // 23505 = unique violation (already shared with this target)
    if ((err as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'Already shared with this target' });
      return;
    }
    throw err;
  }
});

// DELETE /api/maps/:mapId/shares/mine — a share RECIPIENT drops the map from
// their OWN list (leave the share) without deleting it for anyone else. This is
// the recipient counterpart to the owner-only revoke below: it deletes ONLY a
// map_shares row whose target_character_id is the caller's own EVE character, so
// it can never touch another character's grant or a corp/alliance-scoped grant
// (which belongs to the whole org — only an admin can revoke those via :shareId).
// The self-scoped WHERE makes this safe without a broader access check: with no
// matching personal grant it simply deletes nothing and 404s. Must be registered
// BEFORE the ':shareId' route so 'mine' isn't captured as a share UUID.
mapsRouter.delete('/:mapId/shares/mine', async (req, res) => {
  const { mapId } = req.params;
  if (!UUID_RE.test(mapId)) { res.status(404).json({ error: 'Map not found' }); return; }

  // Session-authed only — this is a personal-list action; external API keys
  // don't have a "my list" to leave. authUser resolves the session user id.
  const userId = req.session.userId;
  if (!userId) { res.status(401).json({ error: 'Not authenticated' }); return; }
  const { rows } = await db.query<{ callerChar: number | null }>(
    `SELECT character_id AS "callerChar" FROM users WHERE id = $1`,
    [userId],
  );
  const callerChar = rows[0]?.callerChar ?? null;
  if (callerChar === null) { res.status(400).json({ error: 'No character on account' }); return; }

  const { rowCount } = await db.query(
    `DELETE FROM map_shares WHERE map_id = $1 AND target_character_id = $2`,
    [mapId, callerChar],
  );
  if (rowCount) { res.json({ ok: true, kind: 'share-removed' }); return; }

  // No personal grant. The map may still reach them through a corp or alliance
  // grant, which is ONE row meaning everyone in the org — there is nothing
  // individual to delete, and deleting it would take the map from every
  // member. Record the opt-out instead, so leaving means the same thing to the
  // person either way and the owner can see it happened.
  //
  // Confirm they can actually see the map first, via the same access check
  // every other read uses, so this can't be used to probe for map ids or to
  // accumulate rows against maps the caller has nothing to do with.
  const access = await getMapAccess(mapId, req);
  if (!access || access.accessKind !== 'shared') {
    res.status(404).json({ error: 'No share to leave' }); return;
  }
  const ownerId = await resolveOwnerId(req);
  if (ownerId == null) { res.status(400).json({ error: 'No account owner' }); return; }
  await db.query(
    `INSERT INTO map_share_optouts (map_id, owner_id) VALUES ($1, $2)
     ON CONFLICT (map_id, owner_id) DO NOTHING`,
    [mapId, ownerId],
  );
  res.json({ ok: true, kind: 'opted-out' });
});

// POST /api/maps/:mapId/shares/mine/restore — undo the opt-out above, putting
// an org-shared map back in this account's list. Only ever deletes this
// account's own row, so it cannot affect anyone else; a no-op if they never
// opted out. There is deliberately no counterpart for a PERSONAL share: that
// one deleted the grant itself, and only the owner can give it back.
mapsRouter.post('/:mapId/shares/mine/restore', async (req, res) => {
  const { mapId } = req.params;
  if (!UUID_RE.test(mapId)) { res.status(404).json({ error: 'Map not found' }); return; }
  if (!req.session.userId) { res.status(401).json({ error: 'Not authenticated' }); return; }
  const ownerId = await resolveOwnerId(req);
  if (ownerId == null) { res.status(400).json({ error: 'No account owner' }); return; }
  await db.query(
    `DELETE FROM map_share_optouts WHERE map_id = $1 AND owner_id = $2`,
    [mapId, ownerId],
  );
  res.json({ ok: true });
});

// DELETE /api/maps/:mapId/shares/:shareId — revoke. Personal maps: owner only;
// corp/alliance maps: an admin / alliance-admin of the owning org.
mapsRouter.delete('/:mapId/shares/:shareId', async (req, res) => {
  const { mapId, shareId } = req.params;
  if (!UUID_RE.test(shareId)) { res.status(404).json({ error: 'Share not found' }); return; }
  const access = await requireShareAdmin(res, mapId, req);
  if (!access) return;

  const { rows: revokedShare } = await db.query<{ kind: string; targetId: number }>(
    `DELETE FROM map_shares WHERE id = $1 AND map_id = $2
     RETURNING CASE WHEN target_character_id IS NOT NULL THEN 'character'
                    WHEN target_corp_id      IS NOT NULL THEN 'corp'
                    ELSE 'alliance' END AS kind,
               COALESCE(target_character_id, target_corp_id, target_alliance_id) AS "targetId"`,
    [shareId, mapId],
  );
  if (!revokedShare.length) { res.status(404).json({ error: 'Share not found' }); return; }
  const { kind: revokedKind, targetId: revokedTarget } = revokedShare[0];
  resolveEntityNames([Number(revokedTarget)])
    .then((names) => recordMapAudit(req, mapId, {
      action: 'share.remove', targetId: shareId,
      subject: names.get(Number(revokedTarget))?.name ?? String(revokedTarget),
      details: { values: { kind: revokedKind } },
    }))
    .catch(console.error);
  res.json({ ok: true });
});

// ── Helpers ───────────────────────────────────────────────────────────────────

// At most once every 5s per map: every edit calls this, and an UPDATE of the
// one maps row made every write to a busy map queue behind the others on its
// row lock. The times are used in days (idle-map sweep) and for ordering.
async function touchMap(mapId: string) {
  await db.query(
    `UPDATE maps SET updated_at = NOW(), last_active_at = NOW()
      WHERE id = $1 AND (updated_at IS NULL OR updated_at < NOW() - interval '5 seconds')`,
    [mapId],
  );
}

// Map notes and drawings (routes/mapNotes.ts).
registerMapNotes(mapsRouter, { getMapAccess, requireMapContentWrite });
registerMapReplay(mapsRouter, { requireHistoryAccess: (res, mapId, req) => requireMapAdmin(res, mapId, req, 'audit') });
