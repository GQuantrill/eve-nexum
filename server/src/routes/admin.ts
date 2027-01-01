import { Router, type Request } from 'express';
import { esiFetch } from '../utils/esi.js';
import { getValidToken, isScopeMissing } from '../utils/eveToken.js';
import { SCOPE } from '../utils/esiScopes.js';
import { db } from '../db.js';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { adsOn, allAds, fillAdNames, invalidateAdsCache, adSpots, cleanTagline, cleanWebsite } from '../services/corpAds.js';
import { requireAdminRead } from '../middleware/requireAdminRead.js';
import { requireReportsAccess, isReportsCharacter, corpScopeFor } from '../middleware/requireReportsAccess.js';
import { createUsageShare, deleteUsageShare, usageShareStatus } from '../services/usageStats.js';
import { cachedUsageReport } from './usage.js';
import { isAdmin, isAllianceAdmin } from '../middleware/authContext.js';
import { config } from '../config.js';
import { isDiscordWebhookUrl } from '../services/discord.js';
import { SPECIAL_KINDS } from '../services/killTags.js';
import { getVersionStatus } from '../services/versionCheck.js';
import { createLogger } from '../utils/logger.js';
import { invalidateSessionsForUser } from '../utils/sessionInvalidate.js';
import { audit } from '../services/audit.js';
import {
  parsePresets, resolveWriteScope, readScopePresets, writeScopePresets, MAX_FLAG_PRESETS,
} from '../services/flagPresets.js';
import { readDefaults, captureFrom, clearDefaults } from '../services/uiDefaults.js';
import { readOrgTheme, writeOrgTheme, clearOrgTheme, parseOrgTheme } from '../services/orgTheme.js';
import {
  backgroundWriteScope, listBackgrounds, addBackground, removeBackground, renameBackground,
  setDefaultBackground, readBackgroundImage, sniffImage, BackgroundLimit,
  MAX_BACKGROUNDS, MAX_BACKGROUND_BYTES, MAX_BACKGROUND_NAME,
} from '../services/orgBackgrounds.js';
import { sendBackgroundImage } from './backgrounds.js';
import { resolveEntityNames } from '../services/entityNames.js';
import {
  standingPermitsTarget, grantKindAllowedForInstall,
  requiresPositiveStanding, orgStandingsReaders, type GrantKind,
} from '../services/accessGrants.js';
import {
  getStandingsLoginSettings, setSetting,
  STANDINGS_LOGIN_ENABLED, STANDINGS_LOGIN_THRESHOLD,
} from '../services/appSettings.js';
import { revalidateActiveSessions } from '../services/accessRevalidate.js';
import { groupSiteTiers } from '../utils/siteTier.js';

const log = createLogger('admin');

export const adminRouter = Router();
adminRouter.use(requireAdmin);

// GET /api/admin/version — running version vs the latest upstream GitHub release.
// Admin + alliance-admin only (requireAdmin). Result is cached server-side, so
// admin clients can poll it cheaply without hitting GitHub's rate limit.
adminRouter.get('/version', async (_req, res) => {
  res.json(await getVersionStatus());
});

export const adminReadRouter = Router();
adminReadRouter.use(requireAdminRead);

export const reportsRouter = Router();
reportsRouter.use(requireReportsAccess);

const ROLES = ['alliance_admin', 'admin', 'full', 'edit', 'contributor', 'readonly'] as const;
type Role = (typeof ROLES)[number];

// In-memory caches of corporation / alliance tickers and names for the admin
// user list. The list used to wait on one ESI call per corp whenever an entry
// was over an hour old -- all of them at once, so a reload after an hour took
// seconds and spent the shared ESI error budget. Now a known entry is served
// at once and refreshed in the background when old; only ids never seen are
// waited for, a few at a time. An ESI failure isn't cached (only a 404 is).
interface CorpInfo { ticker: string; name: string }
const NAME_TTL_MS = 6 * 60 * 60 * 1000;
const NAME_FETCH_CONCURRENCY = 8;

function tickerResolver(kind: 'corporation' | 'alliance', url: (id: number) => string) {
  const cache = new Map<number, { value: CorpInfo | null; at: number }>();
  const refreshing = new Set<number>();

  async function fetchOne(id: number): Promise<void> {
    try {
      const r = await esiFetch(url(id));
      if (r.status === 404) { cache.set(id, { value: null, at: Date.now() }); return; }
      if (!r.ok) return;
      const data = await r.json() as { name?: string; ticker?: string };
      cache.set(id, { value: data.ticker && data.name ? { ticker: data.ticker, name: data.name } : null, at: Date.now() });
    } catch (err) {
      log.error(`${kind} lookup failed for ${id}:`, err);
    }
  }

  async function fetchAll(ids: number[]): Promise<void> {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(NAME_FETCH_CONCURRENCY, ids.length) }, async () => {
      while (next < ids.length) await fetchOne(ids[next++]);
    }));
  }

  return async function resolve(ids: number[]): Promise<Map<number, CorpInfo | null>> {
    const unique = [...new Set(ids)].filter((n) => Number.isInteger(n) && n > 0);
    const now = Date.now();
    const missing: number[] = [];
    const stale: number[] = [];
    for (const id of unique) {
      const c = cache.get(id);
      if (!c) missing.push(id);
      else if (now - c.at >= NAME_TTL_MS && !refreshing.has(id)) stale.push(id);
    }
    if (stale.length) {
      for (const id of stale) refreshing.add(id);
      void fetchAll(stale).finally(() => { for (const id of stale) refreshing.delete(id); });
    }
    if (missing.length) await fetchAll(missing);
    const out = new Map<number, CorpInfo | null>();
    for (const id of unique) out.set(id, cache.get(id)?.value ?? null);
    return out;
  };
}

const resolveCorps = tickerResolver('corporation', (id) => `https://esi.evetech.net/v5/corporations/${id}/`);
const resolveAlliances = tickerResolver('alliance', (id) => `https://esi.evetech.net/v3/alliances/${id}/`);

// GET /api/admin/users — all users with activity stats + corp/blocked status
adminReadRouter.get('/users', async (_req, res) => {
  // Two pre-aggregated subqueries joined into users — avoids the cartesian
  // explosion (COUNT(DISTINCT) over a triple-nested IN) the previous version
  // produced for users with many maps and many signatures.
  const { rows } = await db.query<{
    id:              number;
    characterId:     number;
    characterName:   string;
    role:            string;
    corpId:          number | null;
    allianceId:      number | null;
    blocked:         boolean;
    createdAt:       string;
    lastLogin:       string;
    totalEvents:     number;
    totalSignatures: number;
    lastKnownSystemId:   number | null;
    lastKnownSystemName: string | null;
    lastKnownSystemAt:   string | null;
  }>(`
    SELECT
      u.id,
      u.character_id   AS "characterId",
      u.character_name AS "characterName",
      u.role,
      u.corp_id        AS "corpId",
      u.alliance_id    AS "allianceId",
      u.blocked,
      u.created_at     AS "createdAt",
      u.last_login_at  AS "lastLogin",
      COALESCE(e.cnt, 0) AS "totalEvents",
      COALESCE(s.cnt, 0) AS "totalSignatures",
      u.last_known_system_id AS "lastKnownSystemId",
      lks.name               AS "lastKnownSystemName",
      u.last_known_system_at AS "lastKnownSystemAt"
    FROM users u
    LEFT JOIN solar_systems lks ON lks.id = u.last_known_system_id
    LEFT JOIN (
      SELECT user_id, COUNT(*)::int AS cnt FROM user_events GROUP BY user_id
    ) e ON e.user_id = u.id
    LEFT JOIN (
      -- Attribute each signature to the character who SCANNED it
      -- (created_by_user_id), not the map's owner. Grouping by the owner piled
      -- every corp-map signature onto the one director and showed 0 for everyone
      -- else, while the systems count (from user_events, keyed on the actor)
      -- stayed correct — the reported "systems work, signatures don't" bug.
      SELECT created_by_user_id AS user_id, COUNT(*)::int AS cnt
      FROM reportable_signatures
      WHERE created_by_user_id IS NOT NULL
      GROUP BY created_by_user_id
    ) s ON s.user_id = u.id
    ORDER BY u.last_login_at DESC NULLS LAST
  `);

  const [corpInfo, allianceInfo] = await Promise.all([
    resolveCorps(rows.map((r) => r.corpId).filter((id): id is number => id !== null)),
    resolveAlliances(rows.map((r) => r.allianceId).filter((id): id is number => id !== null)),
  ]);
  const users = rows.map((r) => {
    const cInfo = r.corpId     !== null ? corpInfo.get(r.corpId)         : null;
    const aInfo = r.allianceId !== null ? allianceInfo.get(r.allianceId) : null;
    return {
      ...r,
      corpTicker:     cInfo?.ticker ?? null,
      corpName:       cInfo?.name   ?? null,
      allianceTicker: aInfo?.ticker ?? null,
      allianceName:   aInfo?.name   ?? null,
    };
  });

  res.json({ users });
});

// PATCH /api/admin/users/:id/role
adminRouter.patch('/users/:id/role', async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  const { role } = req.body as { role?: string };

  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'invalid user id' });
    return;
  }
  if (!ROLES.includes(role as Role)) {
    res.status(400).json({ error: `role must be one of: ${ROLES.join(', ')}` });
    return;
  }

  const actorRole = req.session.role ?? 'readonly';
  const newRoleReq = role as Role;

  // Block self-demote — an admin removing their own admin role mid-session
  // would lock themselves out unless another admin exists. Forcing them to
  // go through another admin avoids accidental lockout. (alliance_admin ->
  // admin is not a lockout, so it's allowed.)
  if (userId === req.session.userId && !isAdmin(newRoleReq)) {
    res.status(400).json({ error: 'You cannot demote yourself' });
    return;
  }

  const targetRows = await db.query<{ character_id: number; role: string; corp_id: number | null; alliance_id: number | null }>(
    `SELECT character_id, role, corp_id, alliance_id FROM users WHERE id = $1`,
    [userId],
  );
  const t0 = targetRows.rows[0];
  if (!t0 || !inCallersOrg(req, t0.corp_id, t0.alliance_id)) { res.status(404).json({ error: 'User not found' }); return; }
  const target = targetRows.rows[0];

  // Privilege-escalation guard: only an alliance admin can grant the
  // alliance_admin role or alter someone who already holds it. Stops a corp
  // admin from minting an alliance admin (themselves or anyone else).
  if ((newRoleReq === 'alliance_admin' || target.role === 'alliance_admin') && !isAllianceAdmin(actorRole)) {
    res.status(403).json({ error: 'Only an alliance admin can manage the alliance admin role' });
    return;
  }

  // The configured ADMIN_CHAR_ID is auto-promoted on every login, so demoting
  // them below admin here just creates confusing churn next login.
  if (config.adminCharId !== null && target.character_id === config.adminCharId && !isAdmin(newRoleReq)) {
    res.status(400).json({ error: 'Cannot demote the configured ADMIN_CHAR_ID' });
    return;
  }

  if (target.role === role) { res.json({ ok: true, unchanged: true }); return; }

  const newRole = role as Role;
  await db.query(`UPDATE users SET role = $1, updated_at = NOW() WHERE id = $2`, [newRole, userId]);
  await audit(req, userId, target.character_id, 'role_change', target.role, newRole);
  // A live session carries a login-time role snapshot; drop the user's sessions so
  // the change takes effect immediately (a demotion otherwise keeps its old map
  // write access until re-login / the 7-day cookie TTL). Matches the block handler.
  await invalidateSessionsForUser(userId);

  res.json({ ok: true });
});

// POST /api/admin/users/:id/block — block a user from logging in
adminRouter.post('/users/:id/block', async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'invalid user id' });
    return;
  }
  if (userId === req.session.userId) {
    res.status(400).json({ error: 'You cannot block yourself' });
    return;
  }

  const { rows } = await db.query<{ character_id: number; blocked: boolean; role: string; corp_id: number | null; alliance_id: number | null }>(
    `SELECT character_id, blocked, role, corp_id, alliance_id FROM users WHERE id = $1`,
    [userId],
  );
  if (!rows.length || !inCallersOrg(req, rows[0].corp_id, rows[0].alliance_id)) { res.status(404).json({ error: 'User not found' }); return; }
  const target = rows[0];

  // An alliance admin can only be blocked by another alliance admin — a corp
  // admin must not be able to lock one out.
  if (target.role === 'alliance_admin' && !isAllianceAdmin(req.session.role ?? 'readonly')) {
    res.status(403).json({ error: 'Only an alliance admin can block an alliance admin' });
    return;
  }

  if (config.adminCharId !== null && target.character_id === config.adminCharId) {
    res.status(400).json({ error: 'Cannot block the configured ADMIN_CHAR_ID' });
    return;
  }

  if (target.blocked) { res.json({ ok: true, unchanged: true }); return; }

  await db.query(`UPDATE users SET blocked = TRUE, updated_at = NOW() WHERE id = $1`, [userId]);
  await audit(req, userId, target.character_id, 'block', 'false', 'true');
  // Kill any live sessions so the block takes effect immediately rather than
  // waiting up to the cookie TTL for the user to log out and back in.
  const killed = await invalidateSessionsForUser(userId);

  res.json({ ok: true, sessionsKilled: killed });
});

// POST /api/admin/users/:id/unblock
adminRouter.post('/users/:id/unblock', async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'invalid user id' });
    return;
  }

  const { rows } = await db.query<{ character_id: number; blocked: boolean; corp_id: number | null; alliance_id: number | null }>(
    `SELECT character_id, blocked, corp_id, alliance_id FROM users WHERE id = $1`,
    [userId],
  );
  if (!rows.length || !inCallersOrg(req, rows[0].corp_id, rows[0].alliance_id)) { res.status(404).json({ error: 'User not found' }); return; }
  const target = rows[0];

  if (!target.blocked) { res.json({ ok: true, unchanged: true }); return; }

  await db.query(`UPDATE users SET blocked = FALSE, updated_at = NOW() WHERE id = $1`, [userId]);
  await audit(req, userId, target.character_id, 'unblock', 'true', 'false');

  res.json({ ok: true });
});

// POST /api/admin/users/:id/recheck-corp — re-query ESI for the user's
// current corporation. If they've left every allowed corp, auto-block them
// so they can't continue using their current session next time they log in.
// The session itself isn't terminated here — that requires the user to log
// out and back in (or we'd need a session-store invalidate which we don't
// have today).
adminRouter.post('/users/:id/recheck-corp', async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'invalid user id' });
    return;
  }

  const { rows } = await db.query<{ character_id: number; corp_id: number | null; blocked: boolean }>(
    `SELECT character_id, corp_id, blocked FROM users WHERE id = $1`,
    [userId],
  );
  if (!rows.length) { res.status(404).json({ error: 'User not found' }); return; }
  const target = rows[0];

  let liveCorpId: number | null = null;
  try {
    const r = await esiFetch(`https://esi.evetech.net/v4/characters/${target.character_id}/`);
    if (!r.ok) {
      res.status(502).json({ error: `ESI returned ${r.status}` });
      return;
    }
    const data = await r.json() as { corporation_id: number };
    liveCorpId = data.corporation_id;
  } catch (err) {
    log.error('Recheck ESI fetch failed:', err);
    res.status(502).json({ error: 'ESI lookup failed' });
    return;
  }

  const corpChanged   = liveCorpId !== target.corp_id;
  const inAllowedCorp = !config.corpMode || config.corpIds.includes(liveCorpId);
  const shouldBlock   = config.corpMode && !inAllowedCorp && target.character_id !== config.adminCharId;

  if (corpChanged) {
    await db.query(`UPDATE users SET corp_id = $1, updated_at = NOW() WHERE id = $2`, [liveCorpId, userId]);
    await audit(req, userId, target.character_id, 'corp_change',
      target.corp_id !== null ? String(target.corp_id) : null,
      liveCorpId !== null ? String(liveCorpId) : null);
  }

  if (shouldBlock && !target.blocked) {
    await db.query(`UPDATE users SET blocked = TRUE WHERE id = $1`, [userId]);
    await audit(req, userId, target.character_id, 'auto_block_corp_left', 'false', 'true');
    // Live sessions outlive the block flag — drop them so the user can't keep
    // working past their corp departure.
    await invalidateSessionsForUser(userId);
  }

  res.json({
    ok: true,
    corpId:        liveCorpId,
    previousCorpId: target.corp_id,
    inAllowedCorp,
    blocked:       shouldBlock || target.blocked,
  });
});

// ── Login allow-list (access_grants) ─────────────────────────────────────────
// Who may sign in beyond the .env core. .env rows (source='env') are immutable
// here. Every non-env grant must clear the positive-standing prerequisite
// (design 4.0). See access-control-design.md.

// GET /api/admin/access-grants — list all grants with resolved names.
adminRouter.get('/access-grants', async (_req, res) => {
  const { rows } = await db.query<{
    id: string; kind: GrantKind; eve_id: string; source: string;
    note: string | null; created_at: string; added_by_name: string | null;
    role: string | null;
  }>(
    `SELECT g.id, g.kind, g.eve_id, g.source, g.note, g.created_at, g.role,
            u.character_name AS added_by_name
       FROM access_grants g
       LEFT JOIN users u ON u.id = g.added_by_user
      ORDER BY g.kind, g.created_at`,
  );
  // eve_id is BIGINT — node-pg hands it back as a string, which the ESI/name
  // resolvers (they filter on Number.isInteger) and the Map lookups reject.
  // Normalise to a number once. EVE ids fit safely in a JS number.
  const eid = (r: { eve_id: string }) => Number(r.eve_id);
  const [corps, alliances, names] = await Promise.all([
    resolveCorps(rows.filter((r) => r.kind === 'corp').map(eid)),
    resolveAlliances(rows.filter((r) => r.kind === 'alliance').map(eid)),
    resolveEntityNames(rows.filter((r) => r.kind === 'character').map(eid)),
  ]);
  const label = (r: { kind: GrantKind; eve_id: string }): string => {
    const id = eid(r);
    if (r.kind === 'corp')     { const c = corps.get(id);     return c ? `${c.name} [${c.ticker}]` : String(id); }
    if (r.kind === 'alliance') { const a = alliances.get(id); return a ? `${a.name} [${a.ticker}]` : String(id); }
    return names.get(id)?.name ?? String(id);
  };
  res.json(rows.map((r) => ({
    id: r.id, kind: r.kind, eveId: eid(r), source: r.source, note: r.note,
    addedByName: r.added_by_name, createdAt: r.created_at,
    label: label(r), immutable: r.source === 'env',
  })));
});

// GET /api/admin/standings-view — the deployment's OWN contact list (the corp's
// contacts in a corp install, the alliance's in an alliance install), limited to
// corporation + alliance contacts and resolved to name + ticker + standing. Feeds
// the access-page standings viewer. Read-only; access control itself only ever
// reads these same corp/alliance buckets. See access-control-design.md.
adminRouter.get('/standings-view', async (_req, res) => {
  interface Contact { contactKind: 'corporation' | 'alliance'; id: number; name: string; ticker: string | null; standing: number }

  async function loadContacts(table: 'corp_standings' | 'alliance_standings', ownerCol: 'corp_id' | 'alliance_id', ownerIds: number[]): Promise<Contact[]> {
    if (ownerIds.length === 0) return [];
    // MAX(standing): with multiple deployment owner ids the gate admits on the
    // best standing toward a contact, so surface that same effective value.
    const { rows } = await db.query<{ contact_kind: 'corporation' | 'alliance'; contact_id: string; standing: number }>(
      `SELECT contact_kind, contact_id, MAX(standing)::real AS standing
         FROM ${table}
        WHERE ${ownerCol} = ANY($1::bigint[])
          AND contact_kind IN ('corporation', 'alliance')
        GROUP BY contact_kind, contact_id`,
      [ownerIds],
    );
    const corpIds = rows.filter((r) => r.contact_kind === 'corporation').map((r) => Number(r.contact_id));
    const allyIds = rows.filter((r) => r.contact_kind === 'alliance').map((r) => Number(r.contact_id));
    const [corps, alliances] = await Promise.all([resolveCorps(corpIds), resolveAlliances(allyIds)]);
    return rows.map((r) => {
      const id   = Number(r.contact_id);
      const info = r.contact_kind === 'corporation' ? corps.get(id) : alliances.get(id);
      return { contactKind: r.contact_kind, id, name: info?.name ?? String(id), ticker: info?.ticker ?? null, standing: r.standing };
    });
  }

  const [corp, alliance] = await Promise.all([
    config.corpMode     ? loadContacts('corp_standings',     'corp_id',     config.corpIds)     : Promise.resolve(null),
    config.allianceMode ? loadContacts('alliance_standings', 'alliance_id', config.allianceIds) : Promise.resolve(null),
  ]);
  res.json({ corp, alliance });
});

// POST /api/admin/access-grants — add a corp/alliance/character to the allow-list.
adminRouter.post('/access-grants', async (req, res) => {
  const kind = req.body?.kind as GrantKind;
  const eveId = parseInt(String(req.body?.eveId), 10);
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 200) || null : null;

  if (kind !== 'corp' && kind !== 'alliance' && kind !== 'character') {
    res.status(400).json({ error: 'kind must be corp, alliance, or character' }); return;
  }

  // Optional role to hand the character on first login. Same guards as
  // PATCH /users/:id/role, because this grants exactly the same thing — just
  // ahead of the account existing, where there's no users row to check against.
  const roleRaw = req.body?.role;
  let invitedRole: Role | null = null;
  if (roleRaw !== undefined && roleRaw !== null && roleRaw !== '') {
    if (kind !== 'character') {
      // A corp/alliance grant admits everyone in it; a role there would promote
      // an entire organisation on first login.
      res.status(400).json({ error: 'role_character_only', message: 'A role can only be set on a character grant.' }); return;
    }
    if (!ROLES.includes(roleRaw as Role)) {
      res.status(400).json({ error: `role must be one of: ${ROLES.join(', ')}` }); return;
    }
    // Only an alliance admin may mint an alliance admin — mirrors the guard on
    // PATCH /users/:id/role, so an invite can't be used to route around it.
    if (roleRaw === 'alliance_admin' && !isAllianceAdmin(req.session.role ?? 'readonly')) {
      res.status(403).json({ error: 'Only an alliance admin can manage the alliance admin role' }); return;
    }
    invitedRole = roleRaw as Role;
  }
  if (!Number.isInteger(eveId) || eveId <= 0) {
    res.status(400).json({ error: 'invalid eveId' }); return;
  }
  // Alliance grants are alliance-install-only (a corp install ignores alliance
  // standings, so an alliance target could never clear the positive gate).
  if (!grantKindAllowedForInstall(kind)) {
    res.status(400).json({ error: 'alliance_not_supported', message: 'Alliance grants are only available on an alliance installation.' }); return;
  }
  // Positive-standing prerequisite (design 4.0): corp/alliance targets must be
  // held at positive standing; individual characters are exempt (deliberate 1:1
  // grant). Fail-closed for the group kinds.
  if (requiresPositiveStanding(kind) && !(await standingPermitsTarget(kind, eveId))) {
    res.status(403).json({ error: 'standing_not_positive', message: 'The deployment does not hold this entity at positive standing (contacts must be synced and standing must be > 0).' }); return;
  }

  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO access_grants (kind, eve_id, source, note, added_by_user, role)
     VALUES ($1, $2, 'admin', $3, $4, $5)
     ON CONFLICT (kind, eve_id) DO NOTHING
     RETURNING id`,
    [kind, eveId, note, req.session.userId ?? null, invitedRole],
  );
  if (!rows.length) { res.status(409).json({ error: 'already_granted' }); return; }
  await audit(req, null, kind === 'character' ? eveId : null, 'access_grant_add', null,
    invitedRole ? `${kind}:${eveId} role=${invitedRole}` : `${kind}:${eveId}`);
  res.status(201).json({ ok: true, id: rows[0].id });
});

// POST /api/admin/access-grants/:id/invite-mail — open a pre-filled EVE mail in
// the ADMIN's own client, inviting the granted character to the deployment.
//
// Uses ESI's openwindow/newmail, which is covered by esi-ui.open_window.v1 —
// already in SSO_SCOPES, so this needs no new consent and no re-login. It also
// sends nothing on anyone's behalf: the window opens in the caller's client and
// they press send, exactly like the autopilot-waypoint route.
//
// Wording comes from the caller (the admin UI has the translations); the LINK
// does not — the server substitutes %URL% with FRONTEND_URL, so the invite always
// points at this deployment and a client can't aim it somewhere else.
const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:5174';
// Deliberately NOT i18next's {{ }} syntax: the wording is translated client-side,
// so a {{url}} token would be interpolated away there and never reach us.
const URL_PLACEHOLDER = '%URL%';

adminRouter.post('/access-grants/:id/invite-mail', async (req, res) => {
  const { rows } = await db.query<{ kind: GrantKind; eve_id: string }>(
    `SELECT kind, eve_id FROM access_grants WHERE id = $1`, [req.params.id],
  );
  if (!rows.length) { res.status(404).json({ error: 'not_found' }); return; }
  if (rows[0].kind !== 'character') {
    // Corp and alliance grants have no single mail recipient.
    res.status(400).json({ error: 'character_only', message: 'Only a character grant can be mailed an invite.' }); return;
  }
  const recipientId = Number(rows[0].eve_id);
  if (!Number.isInteger(recipientId) || recipientId <= 0) {
    res.status(400).json({ error: 'invalid_recipient' }); return;
  }

  const subject = String(req.body?.subject ?? '').trim().slice(0, 200);
  const bodyRaw = String(req.body?.body ?? '').trim().slice(0, 4000);
  if (!subject || !bodyRaw) { res.status(400).json({ error: 'subject and body are required' }); return; }

  // Always end up with the link in the mail: substitute the placeholder, and if
  // a translation has lost it, append rather than send an invite with no URL.
  const body = bodyRaw.includes(URL_PLACEHOLDER)
    ? bodyRaw.split(URL_PLACEHOLDER).join(FRONTEND_URL)
    : `${bodyRaw}\n\n${FRONTEND_URL}`;

  try {
    let token: string;
    try { token = await getValidToken(req.session.userId!, [SCOPE.openWindow]); }
    catch (err) {
      // Same answer as ESI's own 403 below: a fresh login fixes it.
      if (isScopeMissing(err)) {
        res.status(502).json({ error: 'scope_missing', status: 403, message: 'ESI scope not granted' });
        return;
      }
      throw err;
    }
    const esiRes = await esiFetch('https://esi.evetech.net/latest/ui/openwindow/newmail/', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      // recipients is an array of bare character ids. NOT the {recipient_id,
      // recipient_type} objects that POST /characters/{id}/mail/ takes — the two
      // endpoints look alike and don't share a schema. Sending the object form
      // gets: "failed to coerce value '{...}' into type integer".
      body: JSON.stringify({ subject, body, recipients: [recipientId] }),
    });
    if (!esiRes.ok) {
      // Say WHICH failure it was. The two that actually happen:
      //   520 — ESI can't reach a running client for this character. Either the
      //         game isn't open, or it's open as a different pilot than the one
      //         this Nexum session is bound to.
      //   403 — the token predates esi-ui.open_window.v1 (it has been in
      //         SSO_SCOPES from the start, but a session issued before a scope
      //         change carries the older grant), so a re-login fixes it.
      // Anything else is passed through verbatim rather than guessed at.
      const detail = await esiRes.text().catch(() => '');
      log.warn(`invite mail openwindow failed: ESI ${esiRes.status} ${detail.slice(0, 200)}`);
      const code = esiRes.status === 520 ? 'client_unreachable'
                 : esiRes.status === 403 ? 'scope_missing'
                 : 'esi_failed';
      res.status(502).json({ error: code, status: esiRes.status, message: `ESI returned ${esiRes.status}` });
      return;
    }
    await audit(req, null, recipientId, 'access_grant_invite_mail', null, String(recipientId));
    res.json({ ok: true });
  } catch (err) {
    log.error('Invite mail failed:', err);
    res.status(500).json({ error: 'invite_mail_failed' });
  }
});

// DELETE /api/admin/access-grants/:id — revoke a grant. env rows are immutable.
// Kills the sessions of anyone this grant was the sole reason for admitting.
adminRouter.delete('/access-grants/:id', async (req, res) => {
  const { rows } = await db.query<{ kind: GrantKind; eve_id: number; source: string }>(
    `SELECT kind, eve_id, source FROM access_grants WHERE id = $1`, [req.params.id],
  );
  if (!rows.length) { res.status(404).json({ error: 'not found' }); return; }
  const g = rows[0];
  if (g.source === 'env') {
    res.status(400).json({ error: 'env_immutable', message: 'This grant is seeded from .env and can only be removed by editing .env.' }); return;
  }

  await db.query(`DELETE FROM access_grants WHERE id = $1`, [req.params.id]);
  await audit(req, null, g.kind === 'character' ? g.eve_id : null, 'access_grant_remove', `${g.kind}:${g.eve_id}`, null);

  // Immediately log out anyone the gate no longer permits. Reuse the shared
  // re-validation so the check matches the login gate exactly: it evaluates
  // isLoginPermitted OR standingsPermitLogin, so a user still admitted via the
  // standings auto-admit isn't spuriously logged out just because this explicit
  // grant was removed. Never evicts ADMIN_CHAR_ID.
  const { sessionsKilled } = await revalidateActiveSessions();
  res.json({ ok: true, sessionsKilled });
});

// ── Standings auto-admit ("friends") settings — Phase 3 ──────────────────────

// GET /api/admin/access-settings — current standings auto-admit toggle + level.
// orgStandingsReaders: how many members can keep the standings list the gate
// reads up to date (0 = nobody has allowed it; the page warns).
adminRouter.get('/access-settings', async (_req, res) => {
  const [s, orgStandingsReadersCount] = await Promise.all([getStandingsLoginSettings(), orgStandingsReaders()]);
  res.json({ standingsLoginEnabled: s.enabled, standingsLoginThreshold: s.threshold, orgStandingsReaders: orgStandingsReadersCount });
});

// PATCH /api/admin/access-settings — update the standings auto-admit settings.
adminRouter.patch('/access-settings', async (req, res) => {
  const { enabled, threshold } = req.body as { enabled?: unknown; threshold?: unknown };
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') { res.status(400).json({ error: 'enabled must be a boolean' }); return; }
    await setSetting(STANDINGS_LOGIN_ENABLED, enabled ? 'true' : 'false', req.session.userId ?? null);
  }
  if (threshold !== undefined) {
    if (threshold !== 5 && threshold !== 10) { res.status(400).json({ error: 'threshold must be 5 or 10' }); return; }
    await setSetting(STANDINGS_LOGIN_THRESHOLD, String(threshold), req.session.userId ?? null);
  }
  await audit(req, null, null, 'access_settings_update', null, JSON.stringify({ enabled, threshold }));
  // A settings change can NARROW who's admitted (disabling, or raising the
  // threshold), so immediately evict any live session the new gate no longer
  // permits — otherwise a de-authorised user lingers to the cookie TTL.
  // Widening changes evict nobody, so it's safe to always run.
  const { sessionsKilled } = await revalidateActiveSessions();
  const s = await getStandingsLoginSettings();
  res.json({ standingsLoginEnabled: s.enabled, standingsLoginThreshold: s.threshold, sessionsKilled });
});

// ── Org default UI settings ───────────────────────────────────────────────────
// The org's starting layout, captured from an admin's own configuration.

adminRouter.get('/ui-defaults', async (req, res) => {
  const scope = resolveWriteScope(req);
  // No org: a personal deployment has nobody to set defaults for. Answer the
  // empty shape so the tab can say so, rather than erroring.
  if (!scope) { res.json({ scope: null, settings: {}, prefs: {}, updatedAt: null, updatedByName: null }); return; }
  try {
    res.json({ scope: scope.kind, ...(await readDefaults(scope)) });
  } catch (err) {
    log.error('ui-defaults read failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// PUT captures the CALLER's own configuration. It deliberately accepts no body:
// the server can read everything it needs from the caller's row, which means
// the allowlist and the never-capture rules hold by construction instead of by
// validating whatever a client chose to send.
adminRouter.put('/ui-defaults', async (req, res) => {
  const scope = resolveWriteScope(req);
  if (!scope) { res.status(400).json({ error: 'No org context' }); return; }
  const userId = req.session.userId;
  if (!userId) { res.status(401).json({ error: 'Not authenticated' }); return; }
  try {
    const before = await readDefaults(scope);
    const after  = await captureFrom(userId, scope);
    await audit(req, null, null, 'ui_defaults_update',
      JSON.stringify({ settings: Object.keys(before.settings).length }),
      JSON.stringify({ settings: Object.keys(after.settings).length }));
    res.json({ scope: scope.kind, ...after });
  } catch (err) {
    log.error('ui-defaults capture failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// The org's colour theme (services/orgTheme.ts). Same scope rules as the
// default layout: an alliance admin sets the alliance's, a corp admin their
// corp's. GET answers scope null on an install with no org, for the tab to say.
adminRouter.get('/org-theme', async (req, res) => {
  const scope = resolveWriteScope(req);
  if (!scope) { res.json({ scope: null, theme: null }); return; }
  try {
    res.json({ scope: scope.kind, theme: await readOrgTheme(scope) });
  } catch (err) {
    log.error('org theme read failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

adminRouter.put('/org-theme', async (req, res) => {
  const scope = resolveWriteScope(req);
  if (!scope) { res.status(400).json({ error: 'No org context' }); return; }
  const userId = req.session.userId;
  if (!userId) { res.status(401).json({ error: 'Not authenticated' }); return; }
  const theme = parseOrgTheme(req.body);
  if (!theme) { res.status(400).json({ error: 'A theme is a name and four #rrggbb colours' }); return; }
  try {
    const before = await readOrgTheme(scope);
    await writeOrgTheme(scope, theme, userId);
    await audit(req, null, null, 'org_theme_update',
      before ? JSON.stringify(before.seeds) : null, JSON.stringify(theme.seeds));
    res.json({ scope: scope.kind, theme: await readOrgTheme(scope) });
  } catch (err) {
    log.error('org theme write failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

adminRouter.delete('/org-theme', async (req, res) => {
  const scope = resolveWriteScope(req);
  if (!scope) { res.status(400).json({ error: 'No org context' }); return; }
  try {
    await clearOrgTheme(scope);
    await audit(req, null, null, 'org_theme_clear', null, null);
    res.json({ ok: true });
  } catch (err) {
    log.error('org theme clear failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

adminRouter.delete('/ui-defaults', async (req, res) => {
  const scope = resolveWriteScope(req);
  if (!scope) { res.status(400).json({ error: 'No org context' }); return; }
  try {
    await clearDefaults(scope);
    await audit(req, null, null, 'ui_defaults_clear', null, null);
    res.json({ ok: true });
  } catch (err) {
    log.error('ui-defaults clear failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// ── Map backgrounds ───────────────────────────────────────────────────────────
// Pictures the org's members can show behind the map (services/orgBackgrounds.ts):
// up to five, one the default. Corp and alliance installs only; on a solo
// install the scope is null and the tab says so.

const BG_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A name an admin typed: no control characters, trimmed, capped. */
function backgroundName(v: unknown): string {
  return typeof v === 'string'
    ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_BACKGROUND_NAME)
    : '';
}

adminRouter.get('/backgrounds', async (req, res) => {
  const scope = backgroundWriteScope(req);
  if (!scope) { res.json({ scope: null, backgrounds: [], max: MAX_BACKGROUNDS }); return; }
  try {
    res.json({ scope: scope.kind, backgrounds: await listBackgrounds(scope), max: MAX_BACKGROUNDS });
  } catch (err) {
    log.error('backgrounds read failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// The admin's own org's picture, for the editor (a member's read may point at
// a different org while the alliance has none yet).
adminRouter.get('/backgrounds/:id/image', async (req, res) => {
  const scope = backgroundWriteScope(req);
  if (!scope || !BG_UUID_RE.test(req.params.id)) { res.status(404).json({ error: 'Not found' }); return; }
  try {
    sendBackgroundImage(res, await readBackgroundImage(scope, req.params.id));
  } catch (err) {
    log.error('background image read failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// POST { data: base64 picture, name? }. The admin's browser has already scaled
// it down; here only the size and the real type (from its bytes) are checked.
adminRouter.post('/backgrounds', async (req, res) => {
  const scope = backgroundWriteScope(req);
  if (!scope) { res.status(400).json({ error: 'No org context' }); return; }
  const body = req.body as { data?: unknown; name?: unknown } | undefined;
  if (typeof body?.data !== 'string' || body.data.length > Math.ceil(MAX_BACKGROUND_BYTES / 3) * 4 + 4) {
    res.status(413).json({ error: 'too_big' }); return;
  }
  const buf = Buffer.from(body.data, 'base64');
  const mime = sniffImage(buf);
  if (!mime) { res.status(400).json({ error: 'not_an_image' }); return; }
  if (buf.length > MAX_BACKGROUND_BYTES) { res.status(413).json({ error: 'too_big' }); return; }
  try {
    const added = await addBackground(scope, buf, mime, backgroundName(body.name), req.session.userId ?? null);
    await audit(req, null, null, 'background_add', null, JSON.stringify({ id: added.id, name: added.name, bytes: buf.length }));
    res.json(added);
  } catch (err) {
    if (err instanceof BackgroundLimit) { res.status(409).json({ error: 'limit', max: MAX_BACKGROUNDS }); return; }
    log.error('background add failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// PATCH { name } -- rename.
adminRouter.patch('/backgrounds/:id', async (req, res) => {
  const scope = backgroundWriteScope(req);
  if (!scope || !BG_UUID_RE.test(req.params.id)) { res.status(404).json({ error: 'Not found' }); return; }
  const name = backgroundName((req.body as { name?: unknown } | undefined)?.name);
  try {
    if (!(await renameBackground(scope, req.params.id, name))) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ ok: true });
  } catch (err) {
    log.error('background rename failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

adminRouter.delete('/backgrounds/:id', async (req, res) => {
  const scope = backgroundWriteScope(req);
  if (!scope || !BG_UUID_RE.test(req.params.id)) { res.status(404).json({ error: 'Not found' }); return; }
  try {
    if (!(await removeBackground(scope, req.params.id))) { res.status(404).json({ error: 'Not found' }); return; }
    await audit(req, null, null, 'background_remove', JSON.stringify({ id: req.params.id }), null);
    res.json({ ok: true });
  } catch (err) {
    log.error('background remove failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// PUT { id | null } -- the default members see; null for none.
adminRouter.put('/backgrounds/default', async (req, res) => {
  const scope = backgroundWriteScope(req);
  if (!scope) { res.status(400).json({ error: 'No org context' }); return; }
  const id = (req.body as { id?: unknown } | undefined)?.id ?? null;
  if (id !== null && (typeof id !== 'string' || !BG_UUID_RE.test(id))) { res.status(400).json({ error: 'invalid id' }); return; }
  try {
    if (!(await setDefaultBackground(scope, id))) { res.status(404).json({ error: 'Not found' }); return; }
    await audit(req, null, null, 'background_default', null, JSON.stringify({ id }));
    res.json({ ok: true });
  } catch (err) {
    log.error('background default failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// ── Connection flag presets ───────────────────────────────────────────────────
// Saved {icon, colour, name} templates for connection flags, so an org can
// standardise what a given badge means instead of each pilot inventing their
// own. Scoped like the Discord settings: the admin's own corp, or the alliance
// when an alliance admin runs an alliance-mode deployment.

// GET /api/admin/flag-presets — the org's saved presets, for the admin editor.
adminRouter.get('/flag-presets', async (req, res) => {
  const scope = resolveWriteScope(req);
  // No org: a personal deployment. Answer the empty shape rather than an error
  // so the tab can render its "no corp" state, as the Discord tab does.
  if (!scope) { res.json({ scope: null, presets: [], max: MAX_FLAG_PRESETS }); return; }
  try {
    const presets = await readScopePresets(scope);
    res.json({ scope: scope.kind, presets, max: MAX_FLAG_PRESETS });
  } catch (err) {
    log.error('flag-presets read failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// PUT /api/admin/flag-presets — replace the org's list wholesale.
adminRouter.put('/flag-presets', async (req, res) => {
  const scope = resolveWriteScope(req);
  if (!scope) { res.status(400).json({ error: 'No org context' }); return; }
  // Reject the whole list rather than dropping bad entries: an admin who typed
  // a malformed colour should be told, not left wondering where a preset went.
  const presets = parsePresets((req.body as { presets?: unknown })?.presets);
  if (!presets) { res.status(400).json({ error: 'invalid presets' }); return; }
  try {
    const before = await readScopePresets(scope);
    await writeScopePresets(scope, presets);
    await audit(req, null, null, 'flag_presets_update', JSON.stringify(before), JSON.stringify(presets));
    res.json({ ok: true, scope: scope.kind, presets });
  } catch (err) {
    log.error('flag-presets write failed:', err);
    res.status(500).json({ error: 'Database query failed' });
  }
});

// GET /api/admin/maps — every corp map in the system with owner + stats.
// Used by the admin Maps tab. Personal (solo) maps are excluded by design:
// they belong to a single user and admins shouldn't be poking at them.
adminRouter.get('/maps', async (_req, res) => {
  const { rows } = await db.query<{
    id:                 string;
    name:               string;
    corpId:             number;
    locked:             boolean;
    lastActiveAt:       string;
    createdAt:          string;
    ownerId:            number;
    ownerCharacterId:   number;
    ownerCharacterName: string;
    systemCount:        number;
    connectionCount:    number;
  }>(`
    SELECT
      m.id,
      m.name,
      m.corp_id        AS "corpId",
      m.locked,
      m.last_active_at AS "lastActiveAt",
      m.created_at     AS "createdAt",
      u.id             AS "ownerId",
      u.character_id   AS "ownerCharacterId",
      u.character_name AS "ownerCharacterName",
      COALESCE(s.cnt, 0) AS "systemCount",
      COALESCE(c.cnt, 0) AS "connectionCount"
    FROM maps m
    JOIN users u ON u.id = m.user_id
    LEFT JOIN (
      SELECT map_id, COUNT(*)::int AS cnt FROM map_systems GROUP BY map_id
    ) s ON s.map_id = m.id
    LEFT JOIN (
      SELECT map_id, COUNT(*)::int AS cnt FROM map_connections GROUP BY map_id
    ) c ON c.map_id = m.id
    WHERE m.corp_id IS NOT NULL
    ORDER BY m.last_active_at DESC
  `);

  const corpInfo = await resolveCorps(rows.map((r) => r.corpId));
  const maps = rows.map((r) => {
    const info = corpInfo.get(r.corpId);
    return {
      ...r,
      corpTicker: info?.ticker ?? null,
      corpName:   info?.name   ?? null,
    };
  });

  res.json({ maps });
});

// On a corp/alliance install an admin acts on their own org only: a corp admin
// on their corp, an alliance admin on their alliance. The target's org is the
// user's corp/alliance, or for a map its own corp/alliance scope, else its
// owner's (a personal map). An open install has no orgs: no limit.
function inCallersOrg(req: Request, corpId: number | null, allianceId: number | null): boolean {
  if (!config.restrictedMode) return true;
  const role = req.session.role ?? 'readonly';
  const myCorp = req.session.userCorpId ?? null;
  const myAlliance = req.session.userAllianceId ?? null;
  if (config.allianceMode && isAllianceAdmin(role) && myAlliance != null && allianceId === myAlliance) return true;
  return myCorp != null && corpId === myCorp;
}

const MAP_ORG_SQL = `
    SELECT m.name, m.locked, m.user_id, u.character_id AS owner_char,
           COALESCE(m.corp_id, CASE WHEN m.alliance_id IS NULL THEN u.corp_id END) AS corp_id,
           COALESCE(m.alliance_id, CASE WHEN m.corp_id IS NULL THEN u.alliance_id END) AS alliance_id
    FROM maps m JOIN users u ON u.id = m.user_id
    WHERE m.id = $1
  `;
type MapOrgRow = { name: string; locked: boolean; user_id: number; owner_char: number; corp_id: number | null; alliance_id: number | null };

// POST /api/admin/maps/:id/lock — admin-only "freeze topology" toggle. A
// locked map keeps accepting signatures, structures, and system notes, but
// rejects system / connection / rename mutations from non-admins. Used to
// preserve a chain layout while ops continue.
adminRouter.post('/maps/:id/lock', async (req, res) => {
  const mapId = req.params.id;
  if (!mapId) { res.status(400).json({ error: 'invalid map id' }); return; }

  const { rows } = await db.query<MapOrgRow>(MAP_ORG_SQL, [mapId]);
  if (!rows.length || !inCallersOrg(req, rows[0].corp_id, rows[0].alliance_id)) {
    res.status(404).json({ error: 'Map not found' }); return;
  }
  const m = rows[0];

  if (m.locked) { res.json({ ok: true, unchanged: true }); return; }

  await db.query(`UPDATE maps SET locked = TRUE, updated_at = NOW() WHERE id = $1`, [mapId]);
  await audit(req, m.user_id, m.owner_char, 'force_lock_map', null, m.name);
  res.json({ ok: true });
});

// POST /api/admin/maps/:id/unlock — force-unlock any locked map, regardless
// of who owns it. Used when an owner has logged out and left their corp map
// locked.
adminRouter.post('/maps/:id/unlock', async (req, res) => {
  const mapId = req.params.id;
  if (!mapId) { res.status(400).json({ error: 'invalid map id' }); return; }

  const { rows } = await db.query<MapOrgRow>(MAP_ORG_SQL, [mapId]);
  if (!rows.length || !inCallersOrg(req, rows[0].corp_id, rows[0].alliance_id)) {
    res.status(404).json({ error: 'Map not found' }); return;
  }
  const m = rows[0];

  if (!m.locked) { res.json({ ok: true, unchanged: true }); return; }

  await db.query(`UPDATE maps SET locked = FALSE, updated_at = NOW() WHERE id = $1`, [mapId]);
  await audit(req, m.user_id, m.owner_char, 'force_unlock_map', m.name, null);
  res.json({ ok: true });
});

// DELETE /api/admin/maps/:id — force-delete any map. ON DELETE CASCADE on
// map_systems / map_connections / map_signatures handles the rest.
adminRouter.delete('/maps/:id', async (req, res) => {
  const mapId = req.params.id;
  if (!mapId) { res.status(400).json({ error: 'invalid map id' }); return; }

  const { rows } = await db.query<MapOrgRow>(MAP_ORG_SQL, [mapId]);
  if (!rows.length || !inCallersOrg(req, rows[0].corp_id, rows[0].alliance_id)) {
    res.status(404).json({ error: 'Map not found' }); return;
  }
  const m = rows[0];

  await db.query(`DELETE FROM maps WHERE id = $1`, [mapId]);
  await audit(req, m.user_id, m.owner_char, 'force_delete_map', m.name, null);
  res.json({ ok: true });
});

// ── Discord notification settings ─────────────────────────────────────────────
// Region filter + per-event-type toggles + per-map exclusions for the Discord
// webhook notifications. Scoped to the admin's own org — corp OR alliance. An
// alliance deployment's admin (alliance_admin) manages the alliance's settings;
// otherwise the admin's corp. See discord_filters_feature.md.

type DiscordScope = { kind: 'corp' | 'alliance'; id: number };

// Which org's Discord settings this admin manages. Alliance takes precedence in
// an alliance-mode deployment when the caller is an alliance admin; otherwise
// the caller's corp. null when the caller has no org (personal deployment).
function resolveDiscordScope(req: Request): DiscordScope | null {
  const role       = req.session.role ?? 'readonly';
  const allianceId = req.session.userAllianceId ?? null;
  const corpId     = req.session.userCorpId ?? null;
  if (config.allianceMode && allianceId != null && isAllianceAdmin(role)) return { kind: 'alliance', id: allianceId };
  if (corpId != null) return { kind: 'corp', id: corpId };
  return null;
}

// Vocab for the wormhole notification filters. Classes/sizes are validated
// against these; type codes are validated by shape (letter + 3 digits, incl.
// K162) since the catalog is dynamic.
const WH_CLASSES = new Set(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C13', 'HS', 'LS', 'NS', 'Thera', 'Pochven', 'Drifter', 'Turnur']);
const WH_SIZES   = new Set(['small', 'medium', 'large', 'xl']);
const WH_TYPE_RE = /^[A-Z][0-9]{3}$/;

interface WhSettingsRow {
  allRegions: boolean; regions: string[]; notifyChains: boolean;
  notifyK162: boolean; notifyExits: boolean; notifyEol: boolean; notifyThera: boolean;
  whTypes: string[]; whClasses: string[]; whSizes: string[];
  connectionsWebhook: string | null; chainsWebhook: string | null;
  exitsMinSecurity: number;
  killWebhook: string | null; killMinIsk: string; // kill_min_isk is BIGINT -> string
  specialKillWebhook: string | null; specialKillKinds: string[];
}
const WH_SETTINGS_COLS = `all_regions AS "allRegions", regions, notify_chains AS "notifyChains",
                          notify_k162 AS "notifyK162", notify_exits AS "notifyExits",
                          notify_eol AS "notifyEol", notify_thera AS "notifyThera",
                          wh_types AS "whTypes", wh_classes AS "whClasses", wh_sizes AS "whSizes",
                          connections_webhook AS "connectionsWebhook", chains_webhook AS "chainsWebhook",
                          exits_min_security AS "exitsMinSecurity",
                          kill_webhook AS "killWebhook", kill_min_isk AS "killMinIsk",
                          special_kill_webhook AS "specialKillWebhook", special_kill_kinds AS "specialKillKinds"`;

// GET /api/admin/discord — current settings + this org's maps with their
// excluded state (excluded = NOT discord_notify).
adminRouter.get('/discord', async (req, res) => {
  const scope = resolveDiscordScope(req);
  if (!scope) {
    res.json({ scope: null, allRegions: true, regions: [], notifyChains: true, notifyK162: false, notifyExits: false, notifyEol: false, notifyThera: false, whTypes: [], whClasses: [], whSizes: [], connectionsWebhook: '', chainsWebhook: '', exitsMinSecurity: 0.45, killWebhook: '', killMinIsk: 0, specialKillWebhook: '', specialKillKinds: [...SPECIAL_KINDS], maps: [] });
    return;
  }
  // Literal SQL per branch (no interpolated identifiers) so the settings table /
  // scope column are never string-built from a variable.
  const settingsP = scope.kind === 'alliance'
    ? db.query<WhSettingsRow>(`SELECT ${WH_SETTINGS_COLS} FROM alliance_discord_settings WHERE alliance_id = $1`, [scope.id])
    : db.query<WhSettingsRow>(`SELECT ${WH_SETTINGS_COLS} FROM corp_discord_settings WHERE corp_id = $1`, [scope.id]);
  const mapsP = scope.kind === 'alliance'
    ? db.query<{ id: string; name: string; excluded: boolean }>(
        `SELECT id, name, NOT discord_notify AS excluded FROM maps WHERE alliance_id = $1 ORDER BY name`, [scope.id])
    : db.query<{ id: string; name: string; excluded: boolean }>(
        `SELECT id, name, NOT discord_notify AS excluded FROM maps WHERE corp_id = $1 ORDER BY name`, [scope.id]);
  const [settings, maps] = await Promise.all([settingsP, mapsP]);
  const row = settings.rows[0];
  res.json({
    scope:        scope.kind,
    allRegions:   row?.allRegions ?? true,
    regions:      row?.regions ?? [],
    notifyChains: row?.notifyChains ?? true,
    // Opt-in, so an org with no saved row reads as off rather than on.
    notifyK162:   row?.notifyK162 ?? false,
    notifyExits:  row?.notifyExits ?? false,
    notifyEol:    row?.notifyEol ?? false,
    notifyThera:  row?.notifyThera ?? false,
    whTypes:      row?.whTypes ?? [],
    whClasses:    row?.whClasses ?? [],
    whSizes:      row?.whSizes ?? [],
    connectionsWebhook: row?.connectionsWebhook ?? '',
    chainsWebhook:      row?.chainsWebhook ?? '',
    exitsMinSecurity:   row?.exitsMinSecurity ?? 0.45,
    killWebhook:        row?.killWebhook ?? '',
    killMinIsk:         Number(row?.killMinIsk ?? 0),
    specialKillWebhook: row?.specialKillWebhook ?? '',
    specialKillKinds:   row?.specialKillKinds ?? [...SPECIAL_KINDS],
    maps:         maps.rows,
  });
});

// PUT /api/admin/discord — set the region filter + event toggles for the org.
adminRouter.put('/discord', async (req, res) => {
  const scope = resolveDiscordScope(req);
  if (!scope) { res.status(400).json({ error: 'No org context' }); return; }

  const body = req.body as {
    allRegions?: unknown; regions?: unknown; notifyChains?: unknown;
    notifyK162?: unknown; notifyExits?: unknown;
    whTypes?: unknown; whClasses?: unknown; whSizes?: unknown;
    connectionsWebhook?: unknown; chainsWebhook?: unknown; exitsMinSecurity?: unknown;
    killWebhook?: unknown; killMinIsk?: unknown;
    notifyEol?: unknown; notifyThera?: unknown;
    specialKillWebhook?: unknown; specialKillKinds?: unknown;
  };
  const allRegions   = body.allRegions !== false;   // default true
  const notifyChains = body.notifyChains !== false; // default true
  // These two are opt-in: anything but an explicit true reads as off.
  const notifyK162   = body.notifyK162  === true;
  const notifyExits  = body.notifyExits === true;
  const notifyEol    = body.notifyEol   === true;
  const notifyThera  = body.notifyThera === true;

  // Minimum kill ISK for the Discord kill alert. Non-negative integer; default 0
  // (notify for every kill the feed surfaces). Always written like the security
  // threshold above (not a secret).
  const killMinIsk = typeof body.killMinIsk === 'number' && Number.isFinite(body.killMinIsk) && body.killMinIsk >= 0
    ? Math.floor(body.killMinIsk)
    : 0;

  // Minimum k-space exit security for the rich exit embed. A finite number
  // clamped to EVE's [-1.0, 1.0] range; default 0.45 (high-sec) when absent or
  // invalid. Not a secret — always written (no webhook-style masking).
  const exitsMinSecurity = typeof body.exitsMinSecurity === 'number' && Number.isFinite(body.exitsMinSecurity)
    ? Math.min(1.0, Math.max(-1.0, body.exitsMinSecurity))
    : 0.45;

  // Webhook URLs. A field that's PRESENT sets the value: empty string clears
  // (NULL), a non-empty value MUST be a real Discord webhook (SSRF guard) or the
  // whole request is rejected. A field that's ABSENT leaves the stored value
  // unchanged (so a partial PUT — e.g. a future API client that doesn't know
  // about webhooks — can't wipe them). `provided` distinguishes the two.
  const resolveWebhook = (v: unknown): { provided: boolean; value: string | null; bad: boolean } => {
    if (typeof v !== 'string') return { provided: false, value: null, bad: false };
    const s = v.trim();
    if (s === '') return { provided: true, value: null, bad: false };
    return isDiscordWebhookUrl(s) ? { provided: true, value: s, bad: false } : { provided: true, value: null, bad: true };
  };
  const conn  = resolveWebhook(body.connectionsWebhook);
  const chain = resolveWebhook(body.chainsWebhook);
  const kill  = resolveWebhook(body.killWebhook);
  const special = resolveWebhook(body.specialKillWebhook);
  if (conn.bad || chain.bad || kill.bad || special.bad) {
    res.status(400).json({ error: 'Webhook must be a Discord webhook URL (https://discord.com/api/webhooks/…)' });
    return;
  }
  let regions = Array.isArray(body.regions)
    ? body.regions.filter((r): r is string => typeof r === 'string')
    : [];

  // Validate region names against the known region list (drop anything bogus).
  if (regions.length) {
    const { rows } = await db.query<{ name: string }>(
      `SELECT name FROM map_regions WHERE name = ANY($1::text[])`, [regions],
    );
    const valid = new Set(rows.map((r) => r.name));
    regions = [...new Set(regions.filter((r) => valid.has(r)))];
  }

  // Wormhole filters — empty array = "all". Sanitise against the known vocab so a
  // bogus code/class/size can never be stored (or later matched against).
  const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const whTypes   = [...new Set(asStrings(body.whTypes).map((s) => s.trim().toUpperCase()).filter((s) => WH_TYPE_RE.test(s)))];
  const whClasses = [...new Set(asStrings(body.whClasses).map((s) => s.trim()).filter((s) => WH_CLASSES.has(s)))];
  const whSizes   = [...new Set(asStrings(body.whSizes).map((s) => s.trim().toLowerCase()).filter((s) => WH_SIZES.has(s)))];
  // Which special kills to alert on. Absent keeps all four (the default); an
  // empty list is allowed, and just means the webhook never fires.
  const specialKillKinds = Array.isArray(body.specialKillKinds)
    ? SPECIAL_KINDS.filter((k) => asStrings(body.specialKillKinds).includes(k))
    : [...SPECIAL_KINDS];

  // On an existing row, only overwrite a webhook column when the field was
  // provided (CASE on the `provided` flag); otherwise keep the stored value.
  const params = [scope.id, allRegions, regions, notifyChains, whTypes, whClasses, whSizes, conn.value, chain.value, conn.provided, chain.provided, exitsMinSecurity, kill.value, kill.provided, killMinIsk, notifyK162, notifyExits, notifyEol, notifyThera, special.value, special.provided, specialKillKinds];
  if (scope.kind === 'alliance') {
    await db.query(
      `INSERT INTO alliance_discord_settings (alliance_id, all_regions, regions, notify_chains, wh_types, wh_classes, wh_sizes, connections_webhook, chains_webhook, exits_min_security, kill_webhook, kill_min_isk, notify_k162, notify_exits, notify_eol, notify_thera, special_kill_webhook, special_kill_kinds, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $12, $13, $15, $16, $17, $18, $19, $20, $22, NOW())
       ON CONFLICT (alliance_id) DO UPDATE
         SET all_regions = EXCLUDED.all_regions, regions = EXCLUDED.regions,
             notify_chains = EXCLUDED.notify_chains, wh_types = EXCLUDED.wh_types,
             wh_classes = EXCLUDED.wh_classes, wh_sizes = EXCLUDED.wh_sizes,
             connections_webhook = CASE WHEN $10 THEN EXCLUDED.connections_webhook ELSE alliance_discord_settings.connections_webhook END,
             chains_webhook      = CASE WHEN $11 THEN EXCLUDED.chains_webhook      ELSE alliance_discord_settings.chains_webhook END,
             exits_min_security = EXCLUDED.exits_min_security,
             kill_webhook = CASE WHEN $14 THEN EXCLUDED.kill_webhook ELSE alliance_discord_settings.kill_webhook END,
             kill_min_isk = EXCLUDED.kill_min_isk,
             notify_k162 = EXCLUDED.notify_k162, notify_exits = EXCLUDED.notify_exits,
             notify_eol = EXCLUDED.notify_eol, notify_thera = EXCLUDED.notify_thera,
             special_kill_webhook = CASE WHEN $21 THEN EXCLUDED.special_kill_webhook ELSE alliance_discord_settings.special_kill_webhook END,
             special_kill_kinds = EXCLUDED.special_kill_kinds,
             updated_at = NOW()`,
      params,
    );
  } else {
    await db.query(
      `INSERT INTO corp_discord_settings (corp_id, all_regions, regions, notify_chains, wh_types, wh_classes, wh_sizes, connections_webhook, chains_webhook, exits_min_security, kill_webhook, kill_min_isk, notify_k162, notify_exits, notify_eol, notify_thera, special_kill_webhook, special_kill_kinds, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $12, $13, $15, $16, $17, $18, $19, $20, $22, NOW())
       ON CONFLICT (corp_id) DO UPDATE
         SET all_regions = EXCLUDED.all_regions, regions = EXCLUDED.regions,
             notify_chains = EXCLUDED.notify_chains, wh_types = EXCLUDED.wh_types,
             wh_classes = EXCLUDED.wh_classes, wh_sizes = EXCLUDED.wh_sizes,
             connections_webhook = CASE WHEN $10 THEN EXCLUDED.connections_webhook ELSE corp_discord_settings.connections_webhook END,
             chains_webhook      = CASE WHEN $11 THEN EXCLUDED.chains_webhook      ELSE corp_discord_settings.chains_webhook END,
             exits_min_security = EXCLUDED.exits_min_security,
             kill_webhook = CASE WHEN $14 THEN EXCLUDED.kill_webhook ELSE corp_discord_settings.kill_webhook END,
             kill_min_isk = EXCLUDED.kill_min_isk,
             notify_k162 = EXCLUDED.notify_k162, notify_exits = EXCLUDED.notify_exits,
             notify_eol = EXCLUDED.notify_eol, notify_thera = EXCLUDED.notify_thera,
             special_kill_webhook = CASE WHEN $21 THEN EXCLUDED.special_kill_webhook ELSE corp_discord_settings.special_kill_webhook END,
             special_kill_kinds = EXCLUDED.special_kill_kinds,
             updated_at = NOW()`,
      params,
    );
  }
  res.json({ ok: true, allRegions, regions, notifyChains, notifyK162, notifyExits, notifyEol, notifyThera, whTypes, whClasses, whSizes, exitsMinSecurity, killMinIsk, specialKillKinds });
});

// PATCH /api/admin/maps/:id/discord — exclude / re-include one of the org's
// maps from Discord notifications. Maps notify by default, so this manages the
// exceptions. Scoped to the admin's org so an admin can't toggle another org's map.
adminRouter.patch('/maps/:id/discord', async (req, res) => {
  const mapId = req.params.id;
  const scope = resolveDiscordScope(req);
  if (!mapId) { res.status(400).json({ error: 'invalid map id' }); return; }
  if (!scope) { res.status(400).json({ error: 'No org context' }); return; }
  const excluded = (req.body as { excluded?: unknown }).excluded === true;

  const { rowCount } = scope.kind === 'alliance'
    ? await db.query(
        `UPDATE maps SET discord_notify = $1, updated_at = NOW() WHERE id = $2 AND alliance_id = $3`,
        [!excluded, mapId, scope.id])
    : await db.query(
        `UPDATE maps SET discord_notify = $1, updated_at = NOW() WHERE id = $2 AND corp_id = $3`,
        [!excluded, mapId, scope.id]);
  if (!rowCount) { res.status(404).json({ error: 'Map not found' }); return; }
  res.json({ ok: true, excluded });
});

// Maps a window query-param value to a Postgres interval string. NULL means
// "no time bound" — used for the 'all' window. Keys are the only values the
// frontend is allowed to send.
const WINDOW_INTERVALS: Record<string, string | null> = {
  '24h':   '24 hours',
  'week':  '7 days',
  'month': '30 days',
  'quarter': '90 days',
  'year':  '365 days',
  'all':   null,
};

function parseWindow(raw: unknown): { key: string; interval: string | null } {
  const key = typeof raw === 'string' && raw in WINDOW_INTERVALS ? raw : 'all';
  return { key, interval: WINDOW_INTERVALS[key] };
}

const USER_FILTERS = new Set([
  'signatures', 'structures', 'active', 'inactive', 'new', 'systemsAdded', 'systemsDeleted',
]);

// GET /api/admin/reports/users — per-user activity summary.
//   ?filter=signatures|structures|active|inactive|new|systemsAdded|systemsDeleted (optional)
//   ?window=24h|week|month|quarter|year|all (default 'all')
//
// Filter narrows rows to users whose chosen activity falls inside the
// window. With no filter (default) every user is returned. A window also
// bounds the count columns (systems added/deleted, signatures by type) to
// activity inside it; the "last ..." timestamps stay lifetime.
// ── Usage (all installs) ────────────────────────────────────────────────
// Monthly active users on this site and across self-hosted installs, and the
// shareable link to the same page. The reports character only: it's every
// install's numbers, not one org's.
reportsRouter.get('/usage', async (req, res) => {
  if (!isReportsCharacter(req)) { res.status(403).json({ error: 'Forbidden' }); return; }
  const [report, share] = await Promise.all([cachedUsageReport(), usageShareStatus()]);
  res.json({ report, share });
});
reportsRouter.post('/usage/share', async (req, res) => {
  if (!isReportsCharacter(req)) { res.status(403).json({ error: 'Forbidden' }); return; }
  res.json({ token: await createUsageShare() });
});
reportsRouter.delete('/usage/share', async (req, res) => {
  if (!isReportsCharacter(req)) { res.status(403).json({ error: 'Forbidden' }); return; }
  await deleteUsageShare();
  res.json({ ok: true });
});

reportsRouter.get('/users', async (req, res) => {
  const scope = corpScopeFor(req);
  if (scope === null) { res.status(403).json({ error: 'No corp affiliation' }); return; }
  const filterRaw = typeof req.query.filter === 'string' ? req.query.filter : '';
  const filter    = USER_FILTERS.has(filterRaw) ? filterRaw : null;
  const window    = parseWindow(req.query.window);

  // Corp scope is $1 if present (admin); reports character has no scope
  // param and the predicate collapses to TRUE. Subsequent params start
  // immediately after.
  const params: unknown[] = scope.param !== null ? [scope.param] : [];
  const corpSql = scope.sql(1);
  // Admins additionally only see users in their scope; reports char sees all.
  // An alliance admin scopes by alliance (matching corpScopeFor's map filter),
  // a corp admin by corp — otherwise the alliance id would be tested against
  // u.corp_id and match nobody.
  const userScope = scope.param !== null
    ? (req.session.role === 'alliance_admin' ? `u.alliance_id = $1` : `u.corp_id = $1`)
    : null;

  // The window as a SQL predicate on a timestamp column. TRUE for 'all', so
  // every activity check below reads the same with or without a window.
  let intervalParam: string | null = null;
  if (window.interval) {
    params.push(window.interval);
    intervalParam = `$${params.length}::interval`;
  }
  const inWindow = (col: string) => (intervalParam ? `${col} >= NOW() - ${intervalParam}` : 'TRUE');

  // Did the user log an event of these types (scoped to the admin's maps when
  // `scoped`; scan events are map-agnostic, as in the counts below)?
  const hasEvent = (types: string[], scoped: boolean) => `EXISTS (
    SELECT 1 FROM user_events e
    ${scoped ? 'JOIN maps m ON m.id = e.map_id' : ''}
    WHERE e.user_id = u.id
      AND e.event_type IN (${types.map((ty) => `'${ty}'`).join(', ')})
      ${scoped ? `AND ${corpSql}` : ''}
      AND ${inWindow('e.created_at')}
  )`;
  const hasStructure = `EXISTS (
    SELECT 1 FROM map_structures st
    JOIN map_systems sys ON sys.id = st.system_id
    JOIN maps        m   ON m.id   = sys.map_id
    WHERE st.created_by_user_id = u.id
      AND ${corpSql}
      AND ${inWindow('st.created_at')}
  )`;
  const hasAnomaly = `EXISTS (
    SELECT 1 FROM map_anomalies a
    JOIN map_systems sys ON sys.id = a.system_id
    JOIN maps        m   ON m.id   = sys.map_id
    WHERE a.created_by_user_id = u.id
      AND ${corpSql}
      AND ${inWindow('GREATEST(a.created_at, a.updated_at)')}
  )`;
  // Anything at all: a login, a move between systems, a scan or jump, a system
  // added or deleted, a structure or anomaly. Event types are fixed literals.
  const isActive = `(
    (u.last_login_at IS NOT NULL AND ${inWindow('u.last_login_at')})
    OR (u.last_known_system_at IS NOT NULL AND ${inWindow('u.last_known_system_at')})
    OR ${hasEvent(['signature', 'jump', 'system_add', 'system_delete'], false)}
    OR ${hasStructure}
    OR ${hasAnomaly}
  )`;

  // Row-inclusion conditions (user-scope + filter). Joined with AND.
  const conditions: string[] = [];
  if (userScope) conditions.push(userScope);
  switch (filter) {
    case 'signatures':     conditions.push(hasEvent(['signature'], false)); break;
    case 'structures':     conditions.push(hasStructure); break;
    case 'systemsAdded':   conditions.push(hasEvent(['system_add'], true)); break;
    case 'systemsDeleted': conditions.push(hasEvent(['system_delete'], true)); break;
    case 'new':            conditions.push(inWindow('u.created_at')); break;
    case 'active':         conditions.push(isActive); break;
    case 'inactive':       conditions.push(`NOT ${isActive}`); break;
  }
  const inclusionWhere = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const { rows } = await db.query(`
    WITH last_corp_sig AS (
      -- Last signature the user scanned, anywhere (from the scan-event log,
      -- map-agnostic). Surfaced as the "Last Signature" column.
      SELECT user_id, MAX(created_at) AS ts
      FROM user_events
      WHERE event_type = 'signature'
      GROUP BY user_id
    ),
    -- "Last active" = the most recent time a user did something of value on a
    -- corp map: added or edited a signature, anomaly, or structure. Combined
    -- with the user's last system-to-system move (last_known_system_at) in the
    -- SELECT below. GREATEST(created_at, updated_at) per row catches edits, not
    -- just the original add.
    last_active AS (
      SELECT user_id, MAX(ts) AS ts FROM (
        SELECT user_id, created_at AS ts
          FROM user_events
          WHERE event_type = 'signature'
        UNION ALL
        SELECT a.created_by_user_id, GREATEST(a.created_at, a.updated_at)
          FROM map_anomalies a
          JOIN map_systems sys ON sys.id = a.system_id
          JOIN maps         m  ON m.id   = sys.map_id
          WHERE ${corpSql} AND a.created_by_user_id IS NOT NULL
        UNION ALL
        SELECT st.created_by_user_id, GREATEST(st.created_at, st.updated_at)
          FROM map_structures st
          JOIN map_systems sys ON sys.id = st.system_id
          JOIN maps         m  ON m.id   = sys.map_id
          WHERE ${corpSql} AND st.created_by_user_id IS NOT NULL
      ) acts
      GROUP BY user_id
    ),
    sig_breakdown AS (
      -- Historical scan activity from the event log — every signature the user
      -- ever scanned, like Systems Added — NOT current live sigs. So a scan
      -- still counts after the hole collapses / the sig despawns / an
      -- overwrite-paste removes it, and cross-map-synced copies don't inflate
      -- it (only real scans via createSignature log an event). Map-agnostic:
      -- the count reflects the user's scanning wherever they did it.
      SELECT user_id, sig_type, COUNT(*)::int AS cnt
      FROM user_events
      WHERE event_type = 'signature' AND sig_type IS NOT NULL
        AND ${inWindow('created_at')}
      GROUP BY user_id, sig_type
    ),
    corp_system_events AS (
      SELECT e.user_id, e.event_type, COUNT(*)::int AS cnt
      FROM user_events e
      JOIN maps m ON m.id = e.map_id
      WHERE e.event_type IN ('system_add', 'system_delete')
        AND ${corpSql}
        AND ${inWindow('e.created_at')}
      GROUP BY e.user_id, e.event_type
    )
    SELECT
      u.id,
      u.character_id   AS "characterId",
      u.character_name AS "characterName",
      u.role,
      u.corp_id        AS "corpId",
      u.alliance_id    AS "allianceId",
      u.last_login_at  AS "lastLogin",
      u.last_known_system_id AS "lastKnownSystemId",
      lks.name               AS "lastKnownSystemName",
      lcs.ts           AS "lastCorpSigAt",
      GREATEST(la.ts, u.last_known_system_at) AS "lastActive",
      COALESCE(
        (SELECT cnt FROM corp_system_events
          WHERE user_id = u.id AND event_type = 'system_add'),
        0
      ) AS "systemsAdded",
      COALESCE(
        (SELECT cnt FROM corp_system_events
          WHERE user_id = u.id AND event_type = 'system_delete'),
        0
      ) AS "systemsDeleted",
      COALESCE(
        (SELECT jsonb_object_agg(sb.sig_type, sb.cnt)
         FROM sig_breakdown sb WHERE sb.user_id = u.id),
        '{}'::jsonb
      ) AS "sigTypeCounts",
      -- Did anything inside the window (lifetime for 'all'), for the headline
      -- "active" count. The same test the Active filter uses.
      ${isActive} AS "activeInWindow"
    FROM users u
    LEFT JOIN solar_systems    lks  ON lks.id       = u.last_known_system_id
    LEFT JOIN last_corp_sig    lcs  ON lcs.user_id  = u.id
    LEFT JOIN last_active      la   ON la.user_id   = u.id
    ${inclusionWhere}
    ORDER BY u.character_name
  `, params);

  const corpIds      = (rows as { corpId: number | null }[]).map((r) => r.corpId).filter((id): id is number => id !== null);
  const allianceIds  = (rows as { allianceId?: number | null }[]).map((r) => r.allianceId ?? null).filter((id): id is number => id !== null);
  const [corpInfo, allianceInfo] = await Promise.all([
    resolveCorps(corpIds),
    resolveAlliances(allianceIds),
  ]);
  const users = (rows as Array<Record<string, unknown> & { corpId: number | null; allianceId: number | null }>).map((r) => {
    const cInfo = r.corpId     !== null ? corpInfo.get(r.corpId)         : null;
    const aInfo = r.allianceId !== null ? allianceInfo.get(r.allianceId) : null;
    return {
      ...r,
      corpTicker:     cInfo?.ticker ?? null,
      corpName:       cInfo?.name   ?? null,
      allianceTicker: aInfo?.ticker ?? null,
      allianceName:   aInfo?.name   ?? null,
    };
  });

  res.json({ users, filter, window: window.key });
});

// Chart bucketing per window. Each entry describes the date_trunc unit, the
// number of buckets to emit via generate_series, the step interval, and the
// human label format. 'all' tries to span from the oldest sig — handled
// dynamically below.
// Day-month-year tick labels for a European default. 24h shows hour-only;
// week and month show DD-MM (year is implied, saves space on busy x-axes);
// year and all-time show MM-YYYY.
const SYSTEMS_CHART_SPEC: Record<string, { trunc: string; step: string; count: number; label: string } | 'all'> = {
  '24h':   { trunc: 'hour',  step: '1 hour',   count: 24, label: 'HH24:00' },
  'week':  { trunc: 'day',   step: '1 day',    count: 7,  label: 'DD-MM' },
  'month': { trunc: 'day',   step: '1 day',    count: 30, label: 'DD-MM' },
  // Weekly: 90 daily bars would be too dense to read. Labelled by week start.
  'quarter': { trunc: 'week', step: '1 week',  count: 13, label: 'DD-MM' },
  'year':  { trunc: 'month', step: '1 month',  count: 12, label: 'MM-YYYY' },
  'all':   'all',
};

// GET /api/admin/reports/systems — aggregate signatures across every map
// (personal + corp), optionally constrained to ?window=24h|week|month|quarter|year|all
// (default 'all'). The chart-series bucketing adapts to the window: hourly for 24h,
// daily for week/month, monthly for year, monthly-from-oldest for all.
reportsRouter.get('/systems', async (req, res) => {
  const scope = corpScopeFor(req);
  if (scope === null) { res.status(403).json({ error: 'No corp affiliation' }); return; }
  const window = parseWindow(req.query.window);
  const interval = window.interval; // null when 'all'

  // Build per-query params. Corp scope param (if any) is always $1, so
  // subsequent params start at $2. Each query rebuilds its own params
  // array to keep indices straightforward.
  const scopeParams: unknown[] = scope.param !== null ? [scope.param] : [];
  const corpSql = scope.sql(1); // 'TRUE' for reports char; 'm.corp_id = $1' for admin
  const buildBase = (extra: unknown[] = []) => [...scopeParams, ...extra];
  const intervalIdx = scopeParams.length + 1;
  const windowClause = interval ? `AND s.created_at >= NOW() - $${intervalIdx}::interval` : '';
  const windowParams: unknown[] = interval ? [interval] : [];

  const [typeRows, whRows, totalRows, nameRows] = await Promise.all([
    db.query<{ sig_type: string; cnt: number }>(`
      SELECT s.sig_type, COUNT(*)::int AS cnt
      FROM reportable_signatures s
      JOIN map_systems sys ON sys.id = s.system_id
      JOIN maps         m  ON m.id   = sys.map_id
      WHERE ${corpSql} ${windowClause}
      GROUP BY s.sig_type
    `, buildBase(windowParams)),
    db.query<{ wh_type: string; cnt: number }>(`
      SELECT UPPER(s.wh_type) AS wh_type, COUNT(*)::int AS cnt
      FROM reportable_signatures s
      JOIN map_systems sys ON sys.id = s.system_id
      JOIN maps         m  ON m.id   = sys.map_id
      WHERE ${corpSql}
        AND s.sig_type = 'wormhole'
        AND COALESCE(NULLIF(TRIM(s.wh_type), ''), NULL) IS NOT NULL
        ${windowClause}
      GROUP BY UPPER(s.wh_type)
      ORDER BY cnt DESC, wh_type
    `, buildBase(windowParams)),
    db.query<{ total: number }>(`
      SELECT COUNT(*)::int AS total
      FROM reportable_signatures s
      JOIN map_systems sys ON sys.id = s.system_id
      JOIN maps         m  ON m.id   = sys.map_id
      WHERE ${corpSql} ${windowClause}
    `, buildBase(windowParams)),
    // Every site name per type, folded into tiers below (factions merged).
    // With where each was (wormhole / null / other space): a few site kinds'
    // scan levels depend on it, and the browser works the levels out.
    db.query<{ sig_type: string; name: string | null; space: 'wh' | 'null' | 'other'; cnt: number }>(`
      SELECT s.sig_type, s.name,
             CASE WHEN sys.system_class ~* '^C[0-9]+$' OR sys.system_class IN ('Thera', 'Drifter') THEN 'wh'
                  WHEN sys.system_class = 'NS' THEN 'null'
                  ELSE 'other' END AS space,
             COUNT(*)::int AS cnt
      FROM reportable_signatures s
      JOIN map_systems sys ON sys.id = s.system_id
      JOIN maps         m  ON m.id   = sys.map_id
      WHERE ${corpSql}
        AND s.sig_type NOT IN ('wormhole', 'unknown')
        ${windowClause}
      GROUP BY 1, 2, 3
    `, buildBase(windowParams)),
  ]);

  // Build the time series for the chart. Bucket size adapts to the window.
  const spec = SYSTEMS_CHART_SPEC[window.key];
  let dailyTotals: Array<{ day: string; count: number }>;

  if (spec === 'all') {
    // Span from the oldest visible sig, bucketed monthly. No-op if there
    // aren't any sigs yet — return an empty series.
    const { rows: dailyRows } = await db.query<{ day: string; count: number }>(`
      WITH bounds AS (
        SELECT date_trunc('month', MIN(s.created_at)) AS start_month
        FROM reportable_signatures s
        JOIN map_systems sys ON sys.id = s.system_id
        JOIN maps         m  ON m.id   = sys.map_id
        WHERE ${corpSql}
      ),
      months AS (
        SELECT generate_series(
          (SELECT start_month FROM bounds),
          date_trunc('month', NOW()),
          INTERVAL '1 month'
        ) AS bucket
      ),
      sig_counts AS (
        SELECT date_trunc('month', s.created_at) AS bucket, COUNT(*)::int AS cnt
        FROM reportable_signatures s
        JOIN map_systems sys ON sys.id = s.system_id
        JOIN maps         m  ON m.id   = sys.map_id
        WHERE ${corpSql}
        GROUP BY 1
      )
      SELECT to_char(months.bucket, 'MM-YYYY') AS day,
             COALESCE(sig_counts.cnt, 0)        AS count
      FROM months
      LEFT JOIN sig_counts ON sig_counts.bucket = months.bucket
      ORDER BY months.bucket
    `, scopeParams);
    dailyTotals = dailyRows.map((r) => ({ day: r.day, count: r.count }));
  } else {
    // spec.count comes after the corp scope param (if any).
    const countIdx = scopeParams.length + 1;
    const { rows: dailyRows } = await db.query<{ day: string; count: number }>(`
      WITH buckets AS (
        SELECT generate_series(
          date_trunc('${spec.trunc}', NOW()) - ($${countIdx}::int - 1) * INTERVAL '${spec.step}',
          date_trunc('${spec.trunc}', NOW()),
          INTERVAL '${spec.step}'
        ) AS bucket
      ),
      sig_counts AS (
        SELECT date_trunc('${spec.trunc}', s.created_at) AS bucket, COUNT(*)::int AS cnt
        FROM reportable_signatures s
        JOIN map_systems sys ON sys.id = s.system_id
        JOIN maps         m  ON m.id   = sys.map_id
        WHERE ${corpSql}
          AND s.created_at >= date_trunc('${spec.trunc}', NOW()) - ($${countIdx}::int - 1) * INTERVAL '${spec.step}'
        GROUP BY 1
      )
      SELECT to_char(buckets.bucket, '${spec.label}') AS day,
             COALESCE(sig_counts.cnt, 0)               AS count
      FROM buckets
      LEFT JOIN sig_counts ON sig_counts.bucket = buckets.bucket
      ORDER BY buckets.bucket
    `, [...scopeParams, spec.count]);
    dailyTotals = dailyRows.map((r) => ({ day: r.day, count: r.count }));
  }

  const byType: Record<string, number> = {};
  for (const r of typeRows.rows) byType[r.sig_type] = r.cnt;

  // Per type, how many of each site tier ('' = sigs with no name yet).
  const namesByType = new Map<string, Array<{ name: string | null; cnt: number }>>();
  for (const r of nameRows.rows) {
    const list = namesByType.get(r.sig_type) ?? [];
    list.push({ name: r.name, cnt: r.cnt });
    namesByType.set(r.sig_type, list);
  }
  const byTier: Record<string, Array<{ tier: string; count: number }>> = {};
  for (const [type, rows] of namesByType) byTier[type] = groupSiteTiers(rows);

  // Named combat/relic/data/gas sites, for the scan-level breakdown.
  const LEVEL_TYPES = new Set(['combat', 'relic', 'data', 'gas']);
  const siteNames = nameRows.rows
    .filter((r) => LEVEL_TYPES.has(r.sig_type) && r.name && r.name.trim())
    .map((r) => ({ type: r.sig_type, name: r.name as string, space: r.space, count: r.cnt }));

  const byWormholeType: Array<{ whType: string; count: number }> =
    whRows.rows.map((r) => ({ whType: r.wh_type, count: r.cnt }));

  res.json({
    total: totalRows.rows[0]?.total ?? 0,
    byType,
    byWormholeType,
    byTier,
    siteNames,
    dailyTotals,
    window: window.key,
  });
});

// GET /api/admin/reports/ghost-sites — every K-space system where a sig
// ending in "Covert Research Facility" has been observed, with the
// metadata captured at first sighting (sun type, planet/moon counts).
// Cluster-wide intel — reports character only; corp admins can't see
// this view (they'd only see noise from their own members anyway).
reportsRouter.get('/ghost-sites', async (req, res) => {
  if (!isReportsCharacter(req)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  const { rows } = await db.query(`
    SELECT
      eve_system_id      AS "eveSystemId",
      system_name        AS "systemName",
      constellation_name AS "constellationName",
      region_name        AS "regionName",
      system_class       AS "systemClass",
      sun_type           AS "sunType",
      planet_count       AS "planetCount",
      moon_count         AS "moonCount",
      observations,
      first_seen_at      AS "firstSeenAt",
      last_seen_at       AS "lastSeenAt"
    FROM ghost_site_systems
    ORDER BY region_name, constellation_name, system_name
  `);
  res.json({ rows });
});

// GET /api/admin/audit — recent admin actions (newest first)
adminRouter.get('/audit', async (_req, res) => {
  const { rows } = await db.query(`
    SELECT
      a.id,
      a.created_at         AS "createdAt",
      a.action,
      a.old_value          AS "oldValue",
      a.new_value          AS "newValue",
      a.actor_character_id AS "actorCharacterId",
      au.character_name    AS "actorCharacterName",
      a.target_character_id AS "targetCharacterId",
      tu.character_name    AS "targetCharacterName"
    FROM admin_audit a
    LEFT JOIN users au ON au.id = a.actor_user_id
    LEFT JOIN users tu ON tu.id = a.target_user_id
    ORDER BY a.created_at DESC
    LIMIT 200
  `);
  res.json({ entries: rows });
});

// ── ISK for extra maps ───────────────────────────────────────────────────────
// Operating surface for the donation feature: whether the wallet reader is
// working, donations that arrived from a character nobody has linked, and a
// manual lever for refunds and goodwill.
//
// Every route here is behind requireAdmin (applied to the whole router) and
// returns nothing unless the feature is enabled, so a corp or alliance
// deployment sees an inert, empty surface.

adminRouter.get('/isk-maps', async (_req, res) => {
  if (!config.iskMaps.enabled) { res.json({ enabled: false }); return; }

  const { rows: reader } = await db.query(
    `SELECT character_id AS "characterId", character_name AS "characterName",
            scopes, credit_from AS "creditFrom", last_ok_at AS "lastOkAt", last_error AS "lastError"
       FROM wallet_reader WHERE character_id = $1`,
    [config.iskMaps.readerCharId],
  );
  // Donations whose character isn't linked to any account. The poller re-matches
  // these automatically if the donor links that character later, so anything
  // lingering here genuinely needs a human.
  const { rows: unmatched } = await db.query(
    `SELECT journal_id AS "journalId", character_id AS "characterId", amount,
            reason, occurred_at AS "occurredAt"
       FROM isk_donations WHERE owner_id IS NULL
      ORDER BY occurred_at DESC LIMIT 100`,
  );
  const { rows: totals } = await db.query<{ credited: string; matched: string }>(
    `SELECT COALESCE(SUM(amount), 0) AS credited,
            COALESCE(SUM(amount) FILTER (WHERE owner_id IS NOT NULL), 0) AS matched
       FROM isk_donations`,
  );

  res.json({
    enabled:      true,
    corpId:       config.iskMaps.corpId,
    readerCharId: config.iskMaps.readerCharId,
    priceIsk:     config.iskMaps.priceIsk,
    mapsPerGrant: config.iskMaps.mapsPerGrant,
    reader:       reader[0] ?? null,
    unmatched,
    totalIsk:     Number(totals[0]?.credited ?? 0),
    matchedIsk:   Number(totals[0]?.matched ?? 0),
  });
});

// Attach an unmatched donation to an account, by any character of that account.
adminRouter.post('/isk-maps/assign', async (req, res) => {
  if (!config.iskMaps.enabled) { res.status(404).json({ error: 'not enabled' }); return; }
  const journalId  = Number(req.body?.journalId);
  const characterId = Number(req.body?.characterId);
  if (!Number.isFinite(journalId) || !Number.isInteger(characterId) || characterId <= 0) {
    res.status(400).json({ error: 'journalId and characterId are required' }); return;
  }

  const { rows: owner } = await db.query<{ owner_id: number | null }>(
    `SELECT owner_id FROM users WHERE character_id = $1`, [characterId],
  );
  if (!owner.length || owner[0].owner_id == null) {
    res.status(404).json({ error: 'No account found for that character' }); return;
  }

  // Only ever fills a NULL owner. An already-credited donation cannot be moved
  // between accounts here, so a mis-click can't silently take maps off someone.
  const { rowCount } = await db.query(
    `UPDATE isk_donations SET owner_id = $1 WHERE journal_id = $2 AND owner_id IS NULL`,
    [owner[0].owner_id, journalId],
  );
  if (!rowCount) { res.status(409).json({ error: 'Donation not found, or already assigned' }); return; }

  await audit(req, req.session.userId!, characterId, 'isk_donation_assign', String(journalId), String(owner[0].owner_id));
  res.json({ ok: true });
});

// Manual allowance adjustment: goodwill, a refund, or crediting something that
// arrived outside the donation flow entirely.
adminRouter.post('/isk-maps/bonus', async (req, res) => {
  const characterId = Number(req.body?.characterId);
  const bonus       = Number(req.body?.bonus);
  if (!Number.isInteger(characterId) || characterId <= 0 || !Number.isInteger(bonus)) {
    res.status(400).json({ error: 'characterId and an integer bonus are required' }); return;
  }
  if (bonus < -1000 || bonus > 1000) { res.status(400).json({ error: 'bonus out of range' }); return; }

  const { rows } = await db.query<{ owner_id: number | null }>(
    `SELECT owner_id FROM users WHERE character_id = $1`, [characterId],
  );
  if (!rows.length || rows[0].owner_id == null) {
    res.status(404).json({ error: 'No account found for that character' }); return;
  }

  // Read the old value first rather than trying to get it back from RETURNING:
  // a subquery there reads the statement's own snapshot and it is not obvious
  // which value you get.
  const { rows: before } = await db.query<{ map_bonus: number }>(
    `SELECT map_bonus FROM owners WHERE id = $1`, [rows[0].owner_id],
  );
  await db.query(`UPDATE owners SET map_bonus = $1 WHERE id = $2`, [bonus, rows[0].owner_id]);
  await audit(req, req.session.userId!, characterId, 'map_bonus', String(before[0]?.map_bonus ?? 0), String(bonus));
  res.json({ ok: true });
});

// ── Corp adverts (services/corpAds.ts) ───────────────────────────────────────
// Every advertiser, how long its run lasts, and taglines waiting for approval.
// Inert ({ enabled: false } / 404) unless ads are on.

adminRouter.get('/ads', async (_req, res) => {
  if (!adsOn()) { res.json({ enabled: false }); return; }
  const ads = (await allAds()).sort((a, b) =>
    Number(!!b.pending) - Number(!!a.pending) || (b.until ?? '').localeCompare(a.until ?? ''));
  res.json({ enabled: true, priceIsk: config.ads.priceIsk, days: config.ads.days, spots: await adSpots(), ads });
});

function adCorpId(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// POST /api/admin/ads/:corpId/tagline { action, pending?, pendingWebsite?, tagline?, website? }
// approve | reject a corp's application (its tagline and website together),
// edit what is showing (a typo, say: goes on the banner at once, the admin
// being the one who approves), or clear it. Approve and reject act only on the application the
// admin was shown: one changed since is refused (409) for a fresh look.
adminRouter.post('/ads/:corpId/tagline', async (req, res) => {
  if (!adsOn()) { res.status(404).json({ error: 'not enabled' }); return; }
  const corpId = adCorpId(req.params.corpId);
  const action = req.body?.action;
  if (!corpId || !['approve', 'reject', 'edit', 'clear'].includes(action)) {
    res.status(400).json({ error: 'corpId and action are required' }); return;
  }
  const { rows } = await db.query<{ tagline: string; website: string }>(
    `SELECT tagline, website FROM corp_ads WHERE corp_id = $1`, [corpId],
  );
  if (!rows.length) { res.status(404).json({ error: 'No advert for that corporation' }); return; }
  const before = rows[0];
  if (action === 'approve' || action === 'reject') {
    const seen = req.body?.pending;
    const seenSite = req.body?.pendingWebsite ?? '';
    if (typeof seen !== 'string' || typeof seenSite !== 'string') {
      res.status(400).json({ error: 'pending and pendingWebsite (as shown) are required' }); return;
    }
    const { rows: done } = await db.query<{ tagline: string; website: string }>(
      action === 'approve'
        ? `UPDATE corp_ads SET tagline = tagline_pending, website = COALESCE(website_pending, ''),
                  tagline_pending = NULL, website_pending = NULL,
                  tagline_pending_by = NULL, tagline_pending_at = NULL
            WHERE corp_id = $1 AND tagline_pending = $2 AND COALESCE(website_pending, '') = $3
            RETURNING tagline, website`
        : `UPDATE corp_ads SET tagline_pending = NULL, website_pending = NULL,
                  tagline_pending_by = NULL, tagline_pending_at = NULL
            WHERE corp_id = $1 AND tagline_pending = $2 AND COALESCE(website_pending, '') = $3
            RETURNING tagline, website`,
      [corpId, seen, seenSite]);
    if (!done.length) { res.status(409).json({ error: 'The application has changed. Check the new one.' }); return; }
    if (action === 'approve') {
      await audit(req, null, null, 'ad_tagline_approve', `${before.tagline} ${before.website}`.trim(), `${done[0].tagline} ${done[0].website}`.trim());
    } else {
      await audit(req, null, null, 'ad_tagline_reject', String(corpId), `${seen} ${seenSite}`.trim());
    }
  } else if (action === 'edit') {
    // Same checks as a member's application (services/corpAds.ts).
    const tagline = cleanTagline(req.body?.tagline ?? '');
    if (tagline == null) { res.status(400).json({ error: 'badTagline' }); return; }
    const website = cleanWebsite(req.body?.website);
    if (website == null) { res.status(400).json({ error: 'badWebsite' }); return; }
    if (!tagline && !website) { res.status(400).json({ error: 'empty' }); return; }
    await db.query(`UPDATE corp_ads SET tagline = $2, website = $3 WHERE corp_id = $1`, [corpId, tagline, website]);
    await audit(req, null, null, 'ad_tagline_edit', `${before.tagline} ${before.website}`.trim(), `${tagline} ${website}`.trim());
  } else {
    await db.query(`UPDATE corp_ads SET tagline = '', website = '' WHERE corp_id = $1`, [corpId]);
    await audit(req, null, null, 'ad_tagline_clear', `${before.tagline} ${before.website}`.trim(), String(corpId));
  }
  invalidateAdsCache();
  res.json({ ok: true });
});

// POST /api/admin/ads/:corpId/suspend { suspended } — off the banner (or back),
// without touching what was paid. The run keeps counting down while off.
adminRouter.post('/ads/:corpId/suspend', async (req, res) => {
  if (!adsOn()) { res.status(404).json({ error: 'not enabled' }); return; }
  const corpId = adCorpId(req.params.corpId);
  const suspended = req.body?.suspended;
  if (!corpId || typeof suspended !== 'boolean') {
    res.status(400).json({ error: 'corpId and suspended are required' }); return;
  }
  const { rowCount } = await db.query(
    `UPDATE corp_ads SET suspended = $1 WHERE corp_id = $2`, [suspended, corpId]);
  if (!rowCount) { res.status(404).json({ error: 'No advert for that corporation' }); return; }
  await audit(req, null, null, 'ad_suspend', String(corpId), String(suspended));
  invalidateAdsCache();
  res.json({ ok: true });
});

// POST /api/admin/ads/grant { corpId } — one free block (config.ads.days), for
// goodwill or a payment that came in some other way. Recorded as a payment
// with a negative journal id, so it can never collide with ESI's own ids.
adminRouter.post('/ads/grant', async (req, res) => {
  if (!adsOn()) { res.status(404).json({ error: 'not enabled' }); return; }
  const corpId = adCorpId(req.body?.corpId);
  if (!corpId) { res.status(400).json({ error: 'corpId is required' }); return; }
  await db.query(
    `INSERT INTO corp_ad_payments (journal_id, corp_id, amount, reason, occurred_at)
     VALUES (-(EXTRACT(EPOCH FROM clock_timestamp()) * 1000000)::bigint, $1, $2, 'admin grant', NOW())`,
    [corpId, config.ads.priceIsk],
  );
  await db.query(`INSERT INTO corp_ads (corp_id) VALUES ($1) ON CONFLICT (corp_id) DO NOTHING`, [corpId]);
  await fillAdNames();
  await audit(req, null, null, 'ad_grant', null, String(corpId));
  invalidateAdsCache();
  res.json({ ok: true });
});
