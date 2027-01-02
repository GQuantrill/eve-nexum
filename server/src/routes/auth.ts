import { Router, type Request, type Response } from 'express';
import { randomBytes } from 'node:crypto';
import { db } from '../db.js';
import { config } from '../config.js';
import { WALLET_SCOPE, pollDonations } from '../services/iskDonations.js';
import { encryptToken } from '../utils/tokenCrypto.js';
import { verifyEveAccessToken } from '../utils/eveJwt.js';
import { createLogger } from '../utils/logger.js';
import { esiFetch } from '../utils/esi.js';
import { forgetPersonalStandings, refreshStandingsForUser } from '../services/standings.js';
import { forgetCharacterCaches } from './character.js';
import { syncCorpStructures } from '../services/structureSync.js';
import { SCOPE, groupsHeld, hasScope, scopesFromAccessToken } from '../utils/esiScopes.js';
import { inviteMailScopes, parseChosenGroups, requestedScopes, scopeOptions } from '../services/ssoScopes.js';
import { isLoginPermitted, standingsPermitLogin } from '../services/accessGrants.js';
import { fetchAffiliations } from '../services/accessRevalidate.js';
import { refreshSessionAffiliation } from '../utils/sessionInvalidate.js';
import { seedDemoMap } from '../services/demoMap.js';
import { settingsSiblings, shareableEntries, setShareSettings } from '../services/sharedSettings.js';
import { publishToUsers } from '../services/userEvents.js';
import { applyPrefsToNewUser, orgScopeFor, readDefaults, resolveReadScope } from '../services/uiDefaults.js';
import { readOrgTheme, type OrgThemeSeeds } from '../services/orgTheme.js';
import type { OrgScope } from '../services/flagPresets.js';

const log = createLogger('auth');

export const authRouter = Router();

const CLIENT_ID     = process.env.EVE_CLIENT_ID!;
const CLIENT_SECRET = process.env.EVE_CLIENT_SECRET!;
const CALLBACK_URL  = process.env.EVE_CALLBACK_URL ?? 'http://localhost:3001/auth/callback';
const FRONTEND_URL  = process.env.FRONTEND_URL ?? 'http://localhost:5174';

const EVE_AUTH_URL  = 'https://login.eveonline.com/v2/oauth/authorize';
const EVE_TOKEN_URL = 'https://login.eveonline.com/v2/oauth/token';

// Which scopes a login asks for lives in services/ssoScopes.ts: every scope
// by default, or the groups the pilot ticked when SSO_SCOPES_MODE=choice.

// Build the SSO authorize redirect with a fresh CSRF state and send the user.
// ?groups= carries the optional scope groups the pilot ticked in the picker;
// without it the login asks for everything.
function beginSso(req: Request, res: Response, scopes?: readonly string[]): void {
  const state = randomBytes(32).toString('hex');
  req.session.oauthState = state;
  const params = new URLSearchParams({
    response_type: 'code',
    redirect_uri:  CALLBACK_URL,
    client_id:     CLIENT_ID,
    scope:         (scopes ?? requestedScopes(parseChosenGroups(req.query.groups))).join(' '),
    state,
  });
  req.session.save((err) => {
    if (err) { res.status(500).json({ error: 'Session error' }); return; }
    res.redirect(`${EVE_AUTH_URL}?${params}`);
  });
}

// Resolve the session's owner (account) id, lazily backfilling it from the DB
// for sessions created before multi-account support shipped.
async function ensureOwnerId(req: Request): Promise<number | null> {
  if (req.session.ownerId != null) return req.session.ownerId;
  if (!req.session.userId) return null;
  const { rows } = await db.query<{ owner_id: number | null }>(
    `SELECT owner_id FROM users WHERE id = $1`, [req.session.userId],
  );
  const oid = rows[0]?.owner_id ?? null;
  if (oid != null) req.session.ownerId = oid;
  return oid;
}

// GET /auth/login  — redirect to EVE SSO for a fresh login
authRouter.get('/login', (req, res) => {
  // A normal login must never carry an add-character link from a stale session.
  delete req.session.addCharacterOwnerId;
  delete req.session.scopeChange;
  delete req.session.scopeReturn;
  beginSso(req, res);
});

// GET /auth/scope-options -- what the login picker draws: the mode, and each
// scope group with whether pilots may untick it. Public: the landing page needs
// it before anyone is signed in.
authRouter.get('/scope-options', (_req, res) => {
  res.json(scopeOptions());
});

// GET /auth/add-character — link another character to the current account.
// Only an authenticated session may do this; the callback reads
// addCharacterOwnerId to attach the returning character to this owner.
authRouter.get('/add-character', async (req, res) => {
  const ownerId = await ensureOwnerId(req);
  if (!req.session.userId || ownerId == null) {
    res.redirect(`${FRONTEND_URL}?error=not_authenticated`);
    return;
  }
  req.session.addCharacterOwnerId = ownerId;
  // ?intent=change: re-authorising a character already on the account with a
  // different set of scopes ("Change what nexum can access"). Same flow, but the
  // app says "access updated" rather than "character added".
  req.session.scopeChange = req.query.intent === 'change';
  delete req.session.scopeReturn;
  beginSso(req, res);
});

// GET /auth/invite-mail-access -- admin only. Re-authorises the signed-in
// character with what it already allows plus opening an EVE mail window, for
// the access page's invite mail. In 'choice' mode no ordinary login asks for
// that, so an admin is asked here, once, when they first need it. Same flow as
// "Change what nexum can access": the character's token is replaced in place,
// and the pilot comes back to the admin page.
authRouter.get('/invite-mail-access', async (req, res) => {
  const role = req.session.role;
  const ownerId = await ensureOwnerId(req);
  if (!req.session.userId || ownerId == null || !(role === 'admin' || role === 'alliance_admin')) {
    res.redirect(`${FRONTEND_URL}?error=not_authenticated`);
    return;
  }
  const { rows } = await db.query<{ esi_scopes: string[] | null }>(
    `SELECT esi_scopes FROM users WHERE id = $1`, [req.session.userId]);
  req.session.addCharacterOwnerId = ownerId;
  req.session.scopeChange = true;
  req.session.scopeReturn = 'admin';
  beginSso(req, res, inviteMailScopes(groupsHeld(rows[0]?.esi_scopes ?? null)));
});

// GET /auth/wallet-reader — admin-only authorisation of the corp wallet reader
// used by ISK-for-maps. A separate errand from logging in: it asks for ONE extra
// scope, and that scope stays out of the login scopes so no ordinary user is ever
// prompted for wallet access (and a deployment whose EVE application lacks the
// scope can't have every login broken by it).
authRouter.get('/wallet-reader', async (req, res) => {
  const role = req.session.role;
  if (!req.session.userId || !(role === 'admin' || role === 'alliance_admin')) {
    res.redirect(`${FRONTEND_URL}?error=not_authenticated`);
    return;
  }
  if (!config.iskMaps.enabled || config.iskMaps.readerCharId <= 0) {
    res.redirect(`${FRONTEND_URL}/admin?wallet_error=not_configured`);
    return;
  }
  req.session.walletReaderFlow = true;
  const state = randomBytes(32).toString('hex');
  req.session.oauthState = state;
  const params = new URLSearchParams({
    response_type: 'code',
    redirect_uri:  CALLBACK_URL,
    client_id:     CLIENT_ID,
    scope:         WALLET_SCOPE,
    state,
  });
  req.session.save((err) => {
    if (err) { res.status(500).json({ error: 'Session error' }); return; }
    res.redirect(`${EVE_AUTH_URL}?${params}`);
  });
});

// Finish a wallet-reader authorisation. Stores the token ONLY for the character
// the deployment nominated, so an admin can't point the reader at themselves (or
// anyone else) by accident, and a stolen admin session can't attach a wallet.
async function completeWalletReaderAuth(code: string, res: Response): Promise<void> {
  const tokenRes = await fetch(EVE_TOKEN_URL, {
    signal: AbortSignal.timeout(15_000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK_URL }),
  });
  if (!tokenRes.ok) {
    log.warn(`Wallet reader: code exchange refused (${tokenRes.status})`);
    res.redirect(`${FRONTEND_URL}/admin?wallet_error=token_exchange`); return;
  }

  const tokens = await tokenRes.json() as { access_token: string; refresh_token: string };
  let claims: { sub: string; name?: string; scp?: string | string[] };
  try { claims = await verifyEveAccessToken(tokens.access_token, CLIENT_ID); }
  catch (err) {
    log.error('Wallet reader token failed verification:', err);
    res.redirect(`${FRONTEND_URL}/admin?wallet_error=token_exchange`); return;
  }

  const characterId = parseInt(claims.sub.split(':')[2], 10);
  if (characterId !== config.iskMaps.readerCharId) {
    log.warn(`Wallet reader: signed in as ${characterId}, but the reader is ${config.iskMaps.readerCharId}`);
    res.redirect(`${FRONTEND_URL}/admin?wallet_error=wrong_character`);
    return;
  }
  const scopes = Array.isArray(claims.scp) ? claims.scp : (claims.scp ? [claims.scp] : []);
  if (!scopes.includes(WALLET_SCOPE)) {
    log.warn('Wallet reader: the wallet scope was not granted');
    res.redirect(`${FRONTEND_URL}/admin?wallet_error=missing_scope`);
    return;
  }

  // credit_from is set once, on first connect, and preserved on re-auth: it is
  // what stops the 30 days of history ESI still returns from being credited
  // retroactively, and a token refresh must not move that line.
  await db.query(
    `INSERT INTO wallet_reader (character_id, character_name, refresh_token, scopes)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (character_id) DO UPDATE
       SET refresh_token = EXCLUDED.refresh_token,
           character_name = EXCLUDED.character_name,
           scopes = EXCLUDED.scopes,
           last_error = NULL`,
    [characterId, claims.name ?? '', encryptToken(tokens.refresh_token), scopes.join(' ')],
  );
  // Check the wallet now rather than at the next poll, so the admin page
  // shows straight away whether the new token works.
  await pollDonations().catch(() => { /* recorded on the reader row */ });
  res.redirect(`${FRONTEND_URL}/admin?wallet=connected`);
}

// GET /auth/callback  — EVE SSO returns here
authRouter.get('/callback', async (req, res) => {
  const { code, state } = req.query as Record<string, string>;

  const expectedState = req.session.oauthState;
  if (!code || !state || !expectedState || state !== expectedState) {
    res.status(400).json({ error: 'Invalid OAuth state' });
    return;
  }
  delete req.session.oauthState;

  // A wallet-reader authorisation shares this callback but is not a login: it
  // must never fall through into the user upsert below.
  if (req.session.walletReaderFlow) {
    delete req.session.walletReaderFlow;
    await completeWalletReaderAuth(code, res);
    return;
  }

  // Captured before any session.regenerate(): if set, this SSO round-trip is
  // an authenticated "add character" link, not a fresh login.
  const addCharacterOwnerId = req.session.addCharacterOwnerId;
  const scopeChange = req.session.scopeChange === true;
  // Where a re-authorisation started, so the pilot goes back there: only the
  // admin page's invite-mail access sets it.
  const returnPath = req.session.scopeReturn === 'admin' ? '/admin/access' : '';
  delete req.session.addCharacterOwnerId;
  delete req.session.scopeChange;
  delete req.session.scopeReturn;

  // Failure redirect target. For an add-character attempt the pilot is still
  // logged in (as their active character), so they land on the app, not the
  // landing page — use ?link_error= so the app can toast the reason. A fresh
  // login uses ?error= which the landing page renders inline.
  const failUrl = (code: string) =>
    `${FRONTEND_URL}?${addCharacterOwnerId != null ? 'link_error' : 'error'}=${code}`;

  try {
    // Exchange code for tokens
    const tokenRes = await fetch(EVE_TOKEN_URL, {
    signal: AbortSignal.timeout(15_000),
      method: 'POST',
      headers: {
        'Content-Type':  'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`,
      },
      body: new URLSearchParams({
        grant_type:   'authorization_code',
        code,
        redirect_uri: CALLBACK_URL,
      }),
    });

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      log.error('Token exchange failed:', err);
      res.status(502).json({ error: 'Token exchange failed' });
      return;
    }

    const tokens = await tokenRes.json() as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };

    // Character info from the JWT (EVE SSO v2), once its signature, issuer,
    // audience and expiry check out.
    let jwtPayload: { sub: string; name: string };
    try { jwtPayload = await verifyEveAccessToken(tokens.access_token, CLIENT_ID); }
    catch (err) {
      log.error('SSO token failed verification:', err);
      res.status(502).json({ error: 'Could not verify the login token' });
      return;
    }

    // sub format: "CHARACTER:EVE:12345678"
    const characterId = parseInt(jwtPayload.sub.split(':')[2], 10);
    if (!characterId) {
      res.status(502).json({ error: 'Could not parse character ID from token' });
      return;
    }

    // Pull the character's corp + alliance from public ESI so we know
    // which corp/alliance to scope standings refreshes to. This used to
    // only run in corp mode; we now always do it so personal standings
    // also have an alliance bucket to target.
    let userCorpId: number | null = null;
    let userAllianceId: number | null = null;
    // True once EVE has answered: then "no alliance" is a fact to store, not a
    // gap to fill from the last login (map shares follow the alliance).
    let affiliationKnown = false;
    try {
      const esiChar = await esiFetch(`https://esi.evetech.net/v4/characters/${characterId}/`);
      if (!esiChar.ok) {
        if (config.restrictedMode) {
          res.redirect(failUrl('corp_check_failed'));
          return;
        }
        // Solo mode: ESI hiccup shouldn't block login.
        log.error(`ESI character lookup failed: ${esiChar.status}`);
      } else {
        const charData = await esiChar.json() as { corporation_id: number; alliance_id?: number };
        userCorpId     = charData.corporation_id;
        userAllianceId = charData.alliance_id ?? null;
        affiliationKnown = true;
        // Restricted deployment: admit the character if the login allow-list
        // (access_grants) has a matching character/corp/alliance grant. The list
        // is seeded from .env CORP_ID/ALLIANCE_ID on boot (the immutable core)
        // and extended live from the admin area, so a friendly corp can be
        // admitted without editing .env. See access-control-design.md.
        if (config.restrictedMode) {
          const ids = { characterId, corpId: userCorpId, allianceId: userAllianceId };
          // Admitted by an explicit allow-list grant, OR (Phase 3) by the
          // standings auto-admit when it's enabled and the pilot is stood at or
          // above the configured friendly threshold.
          const permitted = await isLoginPermitted(ids) || await standingsPermitLogin(ids);
          if (!permitted) {
            res.redirect(failUrl('not_in_corp'));
            return;
          }
        }
      }
    } catch {
      if (config.restrictedMode) {
        res.redirect(failUrl('corp_check_failed'));
        return;
      }
    }

    const expiresAt = new Date(Date.now() + tokens.expires_in * 1000);
    // What this login actually granted; replaces the stored list, so unticking
    // a group and logging in again is how a pilot takes a scope back.
    const grantedScopes = scopesFromAccessToken(tokens.access_token);

    // Role policy:
    //   - Solo mode (no CORP_ID / ALLIANCE_ID set): no admin tooling matters
    //     because there are no other users to manage. Default everyone to
    //     'admin' and force-upgrade existing rows on every login.
    //   - Restricted mode: ADMIN_CHAR_ID is pinned to the deployment's top tier
    //     (alliance_admin when alliance mode is on, else admin); other new users
    //     default to config.defaultUserRole (DEFAULT_USER_ROLE, 'readonly' unless
    //     the deployment opts members straight into 'edit'/'full').
    //   - Invited: an admin can attach a role to a character allow-list entry
    //     ahead of that person ever logging in (the invite flow in the admin
    //     Access tab). It only feeds the INSERT below, so it seeds the account
    //     being created and never touches an existing one — a stale invite can't
    //     re-promote someone an admin has since demoted. ADMIN_CHAR_ID and solo
    //     mode still win, since both are deployment-level policy.
    const isAdminChar = characterId === config.adminCharId;
    const bootstrapRole = config.allianceMode ? 'alliance_admin' : 'admin';
    const { rows: invite } = await db.query<{ role: string | null }>(
      `SELECT role FROM access_grants WHERE kind = 'character' AND eve_id = $1`,
      [characterId],
    );
    const invitedRole = invite[0]?.role ?? null;
    const defaultRole = !config.restrictedMode ? (isAdminChar ? 'admin' : config.openLoginRole)
      : isAdminChar ? bootstrapRole
      : (invitedRole ?? config.defaultUserRole);

    const { rows } = await db.query<{ id: number; role: string; blocked: boolean; inserted: boolean }>(
      `INSERT INTO users (character_id, character_name, access_token, refresh_token, token_expires_at, role, corp_id, alliance_id, last_login_at, esi_scopes)
       VALUES ($1, $2, $3, $4, $5, $6, $8, $10, NOW(), $12)
       ON CONFLICT (character_id) DO UPDATE SET
         character_name   = EXCLUDED.character_name,
         access_token     = EXCLUDED.access_token,
         refresh_token    = EXCLUDED.refresh_token,
         token_expires_at = EXCLUDED.token_expires_at,
         esi_scopes       = COALESCE(EXCLUDED.esi_scopes, users.esi_scopes),
         last_login_at    = NOW(),
         corp_id          = COALESCE($8::int,  users.corp_id),
         alliance_id      = CASE WHEN $14::bool THEN $10::int ELSE users.alliance_id END,
         role             = CASE
           -- ADMIN_CHAR_ID is always pinned to the deployment's top tier
           WHEN $7::int IS NOT NULL AND users.character_id = $7::int THEN $11
           -- Open install: everyone gets OPEN_LOGIN_ROLE ('admin' unless the
           -- deployment chose 'full'; ADMIN_CHAR_ID is handled above)
           WHEN $9::bool THEN $13
           ELSE users.role
         END,
         updated_at       = NOW()
       -- xmax is 0 only on a genuine INSERT; an ON CONFLICT update leaves the
       -- deleting-transaction id set. This is how we tell a brand-new account
       -- from a returning login, which decides whether the org's default layout
       -- is applied (it seeds an account at creation and never touches one
       -- that already exists -- the same rule the invited role above follows).
       RETURNING id, role, blocked, (xmax = 0) AS inserted`,
      [characterId, jwtPayload.name, encryptToken(tokens.access_token), encryptToken(tokens.refresh_token), expiresAt,
       defaultRole, config.adminCharId, userCorpId, !config.restrictedMode, userAllianceId, bootstrapRole,
       grantedScopes, config.openLoginRole, affiliationKnown],
    );

    const userId = rows[0].id;
    const isNewAccount = rows[0].inserted === true;
    // This character's other live sessions (another device) take the corp and
    // alliance EVE gave now; map shares follow them.
    if (affiliationKnown) await refreshSessionAffiliation(userId, userCorpId, userAllianceId);
    const role   = rows[0].role as 'alliance_admin' | 'admin' | 'full' | 'edit' | 'contributor' | 'readonly';

    // Blocked users can never sign in. ADMIN_CHAR_ID is the safety hatch:
    // it can't be blocked by the role/block flow, but if the DB row somehow
    // ends up flagged we still let the configured admin character through.
    if (rows[0].blocked && characterId !== config.adminCharId) {
      res.redirect(failUrl('blocked'));
      return;
    }

    // A login can carry fewer scopes than before ("Change what nexum can
    // access"). Whatever was read under the old ones goes: cached clones and
    // ship, and stored personal contacts when those are no longer allowed.
    forgetCharacterCaches(userId, characterId);
    if (grantedScopes && !hasScope(grantedScopes, SCOPE.charContacts)) {
      await forgetPersonalStandings(characterId)
        .catch((err) => log.error('forgetting personal standings failed:', err));
    }

    // Fire-and-forget standings refresh. Raw access token (not the
    // encrypted-at-rest version) since it's already in memory; the service
    // swallows its own errors so a bad ESI response never breaks the flow.
    const kickStandings = () => refreshStandingsForUser({
      userId, characterId, corpId: userCorpId, allianceId: userAllianceId,
      accessToken: tokens.access_token,
      scopes:      grantedScopes,
    }).catch((err) => log.error('standings refresh kickoff failed:', err));

    // Fire-and-forget corp-structures sync (TTL-gated, role- and scope-gated
    // inside the service). A Station Manager / Director login auto-populates the
    // corp's jump-planner structures; everyone else no-ops and just reads them.
    const kickStructures = () => syncCorpStructures(userId)
      .catch((err) => log.error('structure sync kickoff failed:', err));

    // ── Add-character link ────────────────────────────────────────────────
    // Authenticated "add character" flow: attach this character to the
    // initiating account and return WITHOUT touching the active session — no
    // regenerate, no active-character change. The character's maps follow it
    // onto the owner (merge); the per-owner map cap is enforced at creation
    // time (phase 3) so nothing is deleted here.
    if (addCharacterOwnerId != null) {
      if (!req.session.userId) { res.redirect(failUrl('not_authenticated')); return; }
      await db.query(`UPDATE users SET owner_id = $1 WHERE id = $2`, [addCharacterOwnerId, userId]);
      await db.query(`UPDATE maps  SET owner_id = $1 WHERE user_id = $2`, [addCharacterOwnerId, userId]);
      req.session.ownerId = addCharacterOwnerId;
      // Re-adding the character already signed in ("Change what nexum can
      // access"): this session takes the corp/alliance EVE just gave, or the
      // save below would put back the old one refreshSessionAffiliation fixed.
      if (affiliationKnown && req.session.userId === userId) {
        req.session.userCorpId = userCorpId ?? undefined;
        req.session.userAllianceId = userAllianceId ?? undefined;
      }
      await new Promise<void>((resolve, reject) => { req.session.save((err) => err ? reject(err) : resolve()); });
      kickStandings();
      kickStructures();
      res.redirect(`${FRONTEND_URL}${returnPath}?${scopeChange ? 'access_updated' : 'added'}=${encodeURIComponent(jwtPayload.name)}`);
      return;
    }

    // ── Fresh login ───────────────────────────────────────────────────────
    // Ensure the character has an owner: the one backfilled in phase 1, or a
    // brand-new account for a first-ever login.
    const { rows: ownerRows } = await db.query<{ owner_id: number | null }>(
      `SELECT owner_id FROM users WHERE id = $1`, [userId]);
    let ownerId = ownerRows[0]?.owner_id ?? null;
    if (ownerId == null) {
      const { rows: created } = await db.query<{ id: number }>(`INSERT INTO owners DEFAULT VALUES RETURNING id`);
      ownerId = created[0].id;
      await db.query(`UPDATE users SET owner_id = $1 WHERE id = $2`, [ownerId, userId]);
      await db.query(`UPDATE maps SET owner_id = $1 WHERE user_id = $2 AND owner_id IS NULL`, [ownerId, userId]);
    }

    // First login: seed a starter "Demo Map" so the canvas isn't blank.
    // No-op when the user already has a map. Skipped when INCLUDE_DEMO_MAP is off.
    if (config.includeDemoMap) await seedDemoMap(userId);

    // A brand-new account starts from the org's captured layout, if one is set.
    // Only at creation: the pref columns are NOT NULL with schema defaults, so
    // for an existing member "never touched" cannot be told from "chose the
    // default", and overwriting would discard a real choice. Placed before the
    // snapshot below so the session picks the values up with no extra query.
    if (isNewAccount) {
      // Scope from the ids resolved above, not from the session: the session is
      // not assigned until a few lines further down.
      await applyPrefsToNewUser(userId, orgScopeFor(userCorpId, userAllianceId))
        .catch((e) => log.error('org defaults:', e));
    }

    // Snapshot prefs into the session so /auth/me can answer without a DB call.
    const prefRows = await db.query<{ compact_mode: boolean; snap_to_grid: boolean; show_minimap: boolean; uniform_size: boolean; show_statics: boolean; easy_connect: boolean; connection_thickness: string; route_mode: string; ui_zoom: string; ui_settings: Record<string, unknown>; panel_order: string[] }>(
      `SELECT compact_mode, snap_to_grid, show_minimap, uniform_size, show_statics, easy_connect, connection_thickness, route_mode, ui_zoom, ui_settings, panel_order FROM users WHERE id = $1`,
      [userId],
    );
    const p = prefRows.rows[0];

    // Regenerate to a fresh session ID before assigning credentials — defends
    // against session fixation (a pre-login session ID lingering post-auth).
    await new Promise<void>((resolve, reject) => {
      req.session.regenerate((err) => err ? reject(err) : resolve());
    });

    req.session.userId        = userId;
    req.session.characterId   = characterId;
    req.session.characterName = jwtPayload.name;
    req.session.role          = role;
    req.session.userCorpId    = userCorpId;
    req.session.userAllianceId = userAllianceId;
    req.session.ownerId       = ownerId;
    req.session.prefs         = {
      compactMode: p?.compact_mode ?? false,
      snapToGrid:  p?.snap_to_grid ?? false,
      showMinimap: p?.show_minimap ?? true,
      uniformSize: p?.uniform_size ?? true,
      showStatics: p?.show_statics ?? true,
      easyConnect: p?.easy_connect ?? false,
      connectionThickness: p?.connection_thickness ?? 'standard',
      routeMode:   p?.route_mode ?? 'shortest',
      uiZoom:      p?.ui_zoom != null ? Number(p.ui_zoom) : 1,
      uiSettings:  p?.ui_settings ?? {},
      panelOrder:  p?.panel_order  ?? ['notes', 'signatures'],
    };

    await new Promise<void>((resolve, reject) => {
      req.session.save((err) => err ? reject(err) : resolve());
    });

    kickStandings();
    kickStructures();
    // ?login=success lets the frontend fire a one-time analytics "login" event
    // (it's only present on the post-callback redirect, not on normal loads).
    res.redirect(`${FRONTEND_URL}?login=success`);
  } catch (err) {
    log.error('Auth callback error:', err);
    res.status(500).json({ error: 'Authentication failed' });
  }
});

// POST /auth/logout
authRouter.post('/logout', (req, res) => {
  req.session.destroy(() => {
    // The session row is gone; drop the cookie too, so the browser stops
    // sending a dead id (path and flags must match how it was set).
    res.clearCookie('connect.sid', {
      path: '/', httpOnly: true, sameSite: 'lax',
      secure: (process.env.FRONTEND_URL ?? '').startsWith('https://'),
    });
    res.json({ ok: true });
  });
});

// POST /auth/switch-character — make another character on the same account the
// active one. No SSO: the target's tokens are already stored from when it was
// added. Authorised strictly by owner ownership.
authRouter.post('/switch-character', async (req, res) => {
  const ownerId = await ensureOwnerId(req);
  if (!req.session.userId || ownerId == null) { res.status(401).json({ error: 'Not authenticated' }); return; }
  const targetId = Number((req.body as { userId?: unknown }).userId);
  if (!Number.isInteger(targetId)) { res.status(400).json({ error: 'Invalid userId' }); return; }

  const { rows } = await db.query<{
    owner_id: number | null; character_id: number; character_name: string; role: string;
    corp_id: number | null; alliance_id: number | null; blocked: boolean;
    compact_mode: boolean; snap_to_grid: boolean; show_minimap: boolean; uniform_size: boolean;
    show_statics: boolean; easy_connect: boolean; connection_thickness: string; route_mode: string; ui_zoom: string;
    ui_settings: Record<string, unknown>; panel_order: string[];
  }>(
    `SELECT owner_id, character_id, character_name, role, corp_id, alliance_id, blocked,
            compact_mode, snap_to_grid, show_minimap, uniform_size, show_statics, easy_connect,
            connection_thickness, route_mode, ui_zoom, ui_settings, panel_order
     FROM users WHERE id = $1`,
    [targetId],
  );
  const u = rows[0];
  // Must belong to the same account, and you can't switch into a blocked char.
  if (!u || u.owner_id !== ownerId) { res.status(403).json({ error: 'Not your character' }); return; }
  if (u.blocked && u.character_id !== config.adminCharId) { res.status(403).json({ error: 'Character is blocked' }); return; }

  // The stored corp/alliance is from this character's last login; ask EVE
  // for the current one (map shares follow it). On no answer, the stored one.
  const aff = (await fetchAffiliations([Number(u.character_id)])).get(Number(u.character_id));
  if (aff && (aff.corpId !== u.corp_id || aff.allianceId !== u.alliance_id)) {
    await db.query(`UPDATE users SET corp_id = $1, alliance_id = $2, updated_at = NOW() WHERE id = $3`,
      [aff.corpId, aff.allianceId, targetId]);
    u.corp_id = aff.corpId;
    u.alliance_id = aff.allianceId;
    await refreshSessionAffiliation(targetId, aff.corpId, aff.allianceId);
  }

  req.session.userId        = targetId;
  req.session.characterId   = u.character_id;
  req.session.characterName = u.character_name;
  req.session.role          = u.role as 'alliance_admin' | 'admin' | 'full' | 'edit' | 'contributor' | 'readonly';
  req.session.userCorpId    = u.corp_id;
  // Critical: refresh the alliance too, else the switched-to character keeps the
  // PREVIOUS character's alliance and gets cross-alliance map access/write/mgmt.
  req.session.userAllianceId = u.alliance_id;
  req.session.prefs         = {
    compactMode: u.compact_mode ?? false,
    snapToGrid:  u.snap_to_grid ?? false,
    showMinimap: u.show_minimap ?? true,
    uniformSize: u.uniform_size ?? true,
    showStatics: u.show_statics ?? true,
    easyConnect: u.easy_connect ?? false,
    connectionThickness: u.connection_thickness ?? 'standard',
    routeMode:   u.route_mode ?? 'shortest',
    uiZoom:      u.ui_zoom != null ? Number(u.ui_zoom) : 1,
    uiSettings:  u.ui_settings ?? {},
    panelOrder:  u.panel_order  ?? ['notes', 'signatures'],
  };
  await new Promise<void>((resolve, reject) => { req.session.save((err) => err ? reject(err) : resolve()); });
  res.json({ ok: true });
});

// POST /auth/remove-character — unlink a character from the current account.
// Detaches by clearing owner_id: the character keeps its own data and, on a
// later fresh login, becomes its own standalone account again. Maps already
// merged onto the account stay with it (a merge is one-way). You cannot remove
// the currently-active character — switch away first — which also guarantees an
// account can never strip out its last remaining character.
authRouter.post('/remove-character', async (req, res) => {
  const ownerId = await ensureOwnerId(req);
  if (!req.session.userId || ownerId == null) { res.status(401).json({ error: 'Not authenticated' }); return; }
  const targetId = Number((req.body as { userId?: unknown }).userId);
  if (!Number.isInteger(targetId)) { res.status(400).json({ error: 'Invalid userId' }); return; }
  if (targetId === req.session.userId) { res.status(400).json({ error: 'Cannot remove the active character' }); return; }

  // Scope the UPDATE to this owner so you can only ever detach your own alts.
  const { rowCount } = await db.query(
    `UPDATE users SET owner_id = NULL WHERE id = $1 AND owner_id = $2`,
    [targetId, ownerId],
  );
  if (!rowCount) { res.status(403).json({ error: 'Not your character' }); return; }
  res.json({ ok: true });
});

// GET /auth/org -- public. Which corps / alliances this deployment is run for,
// so the landing page can show their logos above the login button. IDs only:
// they're public in EVE, and returning them grants nothing (login is still
// checked against the character's live affiliation). Empty on an open
// deployment, which shows no logos.
//
// Also the org's colour theme (services/orgTheme.ts) for the landing page to
// wear: the first alliance's that has one on an alliance install, else the
// first corp's. Four colours and a name, nothing private.
authRouter.get('/org', async (_req, res) => {
  let theme: { scope: 'corp' | 'alliance'; name: string; seeds: OrgThemeSeeds } | null = null;
  try {
    theme = await installTheme();
  } catch (err) {
    // The logos matter more than the colours: answer without a theme.
    log.error('org theme read failed:', err);
  }
  res.json({ corpIds: config.corpIds, allianceIds: config.allianceIds, theme });
});

async function installTheme(): Promise<{ scope: 'corp' | 'alliance'; name: string; seeds: OrgThemeSeeds } | null> {
  const scopes: OrgScope[] = [
    ...(config.allianceMode ? config.allianceIds.map((id): OrgScope => ({ kind: 'alliance', id })) : []),
    ...(config.corpMode ? config.corpIds.map((id): OrgScope => ({ kind: 'corp', id })) : []),
  ];
  for (const scope of scopes) {
    const t = await readOrgTheme(scope);
    if (t) return { scope: scope.kind, name: t.name, seeds: t.seeds };
  }
  return null;
}

// GET /auth/me
/** The languages the app ships (web/src/i18n). */
const UI_LANGS = new Set(['en', 'de', 'nl', 'fr', 'es', 'pt', 'zh', 'ko', 'ja', 'ru']);

/**
 * Note that a pilot opened Nexum, for the anonymous usage counts (active users,
 * desktop users, languages: services/telemetry.ts). At most once an hour per
 * pilot; best-effort, never holds up /me.
 */
function touchActivity(userId: number, desktop: boolean, lang: string | undefined): void {
  const l = (lang ?? '').trim().slice(0, 2).toLowerCase();
  db.query(
    `UPDATE users
        SET last_active_at  = NOW(),
            last_desktop_at = CASE WHEN $2 THEN NOW() ELSE last_desktop_at END,
            ui_lang         = COALESCE($3, ui_lang)
      WHERE id = $1
        AND (last_active_at IS NULL OR last_active_at < NOW() - interval '1 hour'
             OR ($2 AND (last_desktop_at IS NULL OR last_desktop_at < NOW() - interval '1 hour'))
             OR ui_lang IS DISTINCT FROM COALESCE($3, ui_lang))`,
    [userId, desktop, UI_LANGS.has(l) ? l : null],
  ).catch(() => { /* best-effort */ });
}

authRouter.get('/me', async (req, res) => {
  if (!req.session.userId) {
    res.json({ user: null });
    return;
  }
  touchActivity(req.session.userId, req.get('x-nexum-desktop') === '1', req.get('x-nexum-lang'));

  // Prefs are read from the DB every time rather than from the session copy:
  // with shared settings another character (another session) can change them,
  // and the session copy would never hear about it. One primary-key read.
  let prefs = req.session.prefs;
  let role  = req.session.role ?? 'readonly';
  let shareSettings = false;
  let firstSeenAt: string | null = null;
  {
    const { rows } = await db.query<{ compact_mode: boolean; snap_to_grid: boolean; show_minimap: boolean; uniform_size: boolean; show_statics: boolean; easy_connect: boolean; connection_thickness: string; route_mode: string; ui_zoom: string; ui_settings: Record<string, unknown>; panel_order: string[]; role: string; share_settings: boolean | null; first_seen: Date | null }>(
      // first_seen: when the account's first character signed in, so the web
      // app can offer its welcome tour to new pilots only (not to an alt added
      // to an old account).
      `SELECT u.compact_mode, u.snap_to_grid, u.show_minimap, u.uniform_size, u.show_statics, u.easy_connect, u.connection_thickness, u.route_mode, u.ui_zoom, u.ui_settings, u.panel_order, u.role, o.share_settings,
              (SELECT MIN(x.created_at) FROM users x WHERE x.id = u.id OR (u.owner_id IS NOT NULL AND x.owner_id = u.owner_id)) AS first_seen
         FROM users u LEFT JOIN owners o ON o.id = u.owner_id WHERE u.id = $1`,
      [req.session.userId],
    );
    const row = rows[0];
    prefs = {
      compactMode: row?.compact_mode ?? false,
      snapToGrid:  row?.snap_to_grid ?? false,
      showMinimap: row?.show_minimap ?? true,
      uniformSize: row?.uniform_size ?? true,
      showStatics: row?.show_statics ?? true,
      easyConnect: row?.easy_connect ?? false,
      connectionThickness: row?.connection_thickness ?? 'standard',
      routeMode:   row?.route_mode ?? 'shortest',
      uiZoom:      row?.ui_zoom != null ? Number(row.ui_zoom) : 1,
      uiSettings:  row?.ui_settings ?? {},
      panelOrder:  row?.panel_order  ?? ['notes', 'signatures'],
    };
    shareSettings = row?.share_settings ?? false;
    firstSeenAt = row?.first_seen ? new Date(row.first_seen).toISOString() : null;
    if (!req.session.role) {
      role = (row?.role as 'alliance_admin' | 'admin' | 'full' | 'edit' | 'contributor' | 'readonly') ?? 'readonly';
      req.session.role = role;
    }
    req.session.prefs = prefs;
  }

  // Last known system is dynamic (updated as the pilot jumps), so it's read
  // fresh from the DB rather than the session prefs cache. Joined to
  // solar_systems for a ready-to-render name + class.
  const { rows: lksRows } = await db.query<{ id: number | null; name: string | null; systemClass: string | null; at: string | null; esiScopes: string[] | null }>(
    `SELECT u.last_known_system_id AS id, s.name, s.class AS "systemClass", u.last_known_system_at AS at,
            u.esi_scopes AS "esiScopes"
     FROM users u LEFT JOIN solar_systems s ON s.id = u.last_known_system_id
     WHERE u.id = $1`,
    [req.session.userId],
  );
  const lk = lksRows[0];
  // Number() guards against node-pg returning the id as a string (it does for
  // BIGINT columns) — the client compares it numerically against map system ids.
  const lastKnownSystem = lk?.id != null
    ? { id: Number(lk.id), name: lk.name, systemClass: lk.systemClass, at: lk.at }
    : null;

  // All characters linked to this account, for the character switcher.
  const ownerId = await ensureOwnerId(req);
  const { rows: charRows } = ownerId != null
    ? await db.query<{ id: number; characterId: number; characterName: string; role: string; corpId: number | null; blocked: boolean; lksId: number | null; lksName: string | null; lksClass: string | null; esiScopes: string[] | null }>(
        `SELECT u.id, u.character_id AS "characterId", u.character_name AS "characterName", u.role,
                u.corp_id AS "corpId", u.blocked, u.esi_scopes AS "esiScopes",
                u.last_known_system_id AS "lksId", s.name AS "lksName", s.class AS "lksClass"
         FROM users u LEFT JOIN solar_systems s ON s.id = u.last_known_system_id
         WHERE u.owner_id = $1 ORDER BY u.character_name`,
        [ownerId])
    : { rows: [] };
  const characters = charRows.map((c) => ({
    id:                  c.id,
    characterId:         c.characterId,
    characterName:       c.characterName,
    role:                c.role,
    corpId:              c.corpId,
    blocked:             c.blocked,
    lastKnownSystemId:   c.lksId != null ? Number(c.lksId) : null,
    lastKnownSystemName: c.lksName,
    lastKnownSystemClass: c.lksClass,
    active:              c.id === req.session.userId,
    // The scope groups this character has granted in full (all of them until
    // its scopes are recorded). Drives the "Needs X. Enable" states.
    scopeGroups:         groupsHeld(c.esiScopes),
  }));

  // Cheap: one indexed read on a two-column key, and only for a member who has
  // an org at all. Not cached on the session deliberately -- prefs are, and that
  // cache has no invalidation, so a changed default would never reach anyone
  // already logged in.
  let orgDefaultSettings: Record<string, unknown> = {};
  let orgTheme: { scope: 'corp' | 'alliance'; name: string; seeds: OrgThemeSeeds } | null = null;
  try {
    const scope = resolveReadScope(req);
    const [defaults, theme] = await Promise.all([readDefaults(scope), readOrgTheme(scope)]);
    orgDefaultSettings = defaults.settings;
    // The org's colour theme is the starting theme for anyone who hasn't
    // picked one, ahead of any theme in the captured layout: 'org' is the
    // theme setting's value for it (web utils/themes.ts).
    if (scope && theme) {
      orgTheme = { scope: scope.kind, name: theme.name, seeds: theme.seeds };
      orgDefaultSettings = { ...orgDefaultSettings, 'nexum.theme': 'org' };
    }
  } catch (err) {
    // Never block sign-in on this: no defaults just means everyone starts from
    // the shipped ones.
    log.error('org defaults read failed:', err);
  }

  res.json({
    user: {
      id:            req.session.userId,
      characterId:   req.session.characterId,
      characterName: req.session.characterName,
      role,
      ownerId,
      characters,
      // The account's characters share one set of settings.
      shareSettings,
      firstSeenAt,
      lastKnownSystem,
      corpMode:      config.corpMode,
      // How logins choose scopes ('all' = no picker), and which scope groups
      // the signed-in character holds.
      scopeMode:     config.ssoScopesMode,
      scopeGroups:   groupsHeld(lk?.esiScopes ?? null),
      allianceMode:  config.allianceMode,
      compactMode:   prefs.compactMode,
      snapToGrid:    prefs.snapToGrid,
      showMinimap:   prefs.showMinimap,
      uniformSize:   prefs.uniformSize ?? true,
      // Default to true for sessions that predate this field — the cached
      // prefs object on disk doesn't carry it, so the literal value would
      // be undefined and the UI would mistakenly read it as "off".
      showStatics:   prefs.showStatics ?? true,
      easyConnect:   prefs.easyConnect ?? false,
      connectionThickness: prefs.connectionThickness ?? 'standard',
      routeMode:     prefs.routeMode ?? 'shortest',
      uiZoom:        prefs.uiZoom ?? 1,
      uiSettings:    prefs.uiSettings ?? {},
      panelOrder:    prefs.panelOrder,
      canViewReports: config.reportsCharId !== null && req.session.characterId === config.reportsCharId,
      // When the external API is off, the UI hides/disables API-key creation.
      externalApiDisabled: config.externalApiDisabled,
      // Idle-lock timeout for this instance (IDLE_LOCK_MINUTES); 0 = never.
      idleLockMinutes: config.idleLockMinutes,
      // The org's starting layout. Delivered here rather than from its own
      // endpoint because it is needed before first paint -- a second round-trip
      // would show the wrong layout and then visibly re-lay-out. Settings only:
      // the pref columns are seeded at account creation (see the login callback)
      // because an untouched NOT NULL column is indistinguishable from a chosen
      // one.
      orgDefaults: orgDefaultSettings,
      // The org's colour theme, or null (services/orgTheme.ts).
      orgTheme,
    },
  });
});

// PATCH /auth/preferences
const MAX_PANELS = 16;
const MAX_PANEL_KEY_LEN = 64;

authRouter.patch('/preferences', async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Not authenticated' }); return; }
  const { compactMode, snapToGrid, showMinimap, uniformSize, showStatics, easyConnect, connectionThickness, routeMode, uiZoom, panelOrder } = req.body as { compactMode?: boolean; snapToGrid?: boolean; showMinimap?: boolean; uniformSize?: boolean; showStatics?: boolean; easyConnect?: boolean; connectionThickness?: string; routeMode?: string; uiZoom?: number; panelOrder?: unknown };
  const VALID_THICKNESS = new Set(['thin', 'standard', 'thick', 'extra']);
  const VALID_ROUTE_MODE = new Set(['shortest', 'secure', 'safer']);

  const sets: string[] = [];
  const vals: unknown[] = [];
  if (typeof compactMode === 'boolean') { sets.push(`compact_mode = $${vals.length + 1}`); vals.push(compactMode); }
  if (typeof snapToGrid  === 'boolean') { sets.push(`snap_to_grid = $${vals.length + 1}`); vals.push(snapToGrid); }
  if (typeof showMinimap === 'boolean') { sets.push(`show_minimap = $${vals.length + 1}`); vals.push(showMinimap); }
  if (typeof uniformSize === 'boolean') { sets.push(`uniform_size = $${vals.length + 1}`); vals.push(uniformSize); }
  if (typeof showStatics === 'boolean') { sets.push(`show_statics = $${vals.length + 1}`); vals.push(showStatics); }
  if (typeof easyConnect === 'boolean') { sets.push(`easy_connect = $${vals.length + 1}`); vals.push(easyConnect); }
  if (typeof connectionThickness === 'string' && VALID_THICKNESS.has(connectionThickness)) {
    sets.push(`connection_thickness = $${vals.length + 1}`); vals.push(connectionThickness);
  }
  if (typeof routeMode === 'string' && VALID_ROUTE_MODE.has(routeMode)) {
    sets.push(`route_mode = $${vals.length + 1}`); vals.push(routeMode);
  }
  if (typeof uiZoom === 'number' && Number.isFinite(uiZoom)) {
    const clamped = Math.min(1.5, Math.max(0.8, uiZoom));
    sets.push(`ui_zoom = $${vals.length + 1}`); vals.push(clamped);
  }
  if (panelOrder !== undefined) {
    if (!Array.isArray(panelOrder) || panelOrder.length > MAX_PANELS ||
        !panelOrder.every((p) => typeof p === 'string' && p.length > 0 && p.length <= MAX_PANEL_KEY_LEN)) {
      res.status(400).json({ error: 'panelOrder must be an array of short strings' });
      return;
    }
    sets.push(`panel_order = $${vals.length + 1}`); vals.push(panelOrder);
  }
  if (!sets.length) { res.status(400).json({ error: 'Nothing to update' }); return; }

  await db.query(
    `UPDATE users SET ${sets.join(', ')}, updated_at = NOW(), settings_updated_at = NOW() WHERE id = $${vals.length + 1}`,
    [...vals, req.session.userId],
  );
  // Shared settings: the same change on every linked character, then pushed to
  // their open tabs (and this character's other tabs and devices).
  const siblings = await settingsSiblings(req.session.userId);
  if (siblings.length) {
    await db.query(
      `UPDATE users SET ${sets.join(', ')}, updated_at = NOW() WHERE id = ANY($${vals.length + 1}::int[])`,
      [...vals, siblings],
    );
  }
  const applied: Record<string, unknown> = {};
  if (typeof compactMode === 'boolean') applied.compactMode = compactMode;
  if (typeof snapToGrid  === 'boolean') applied.snapToGrid  = snapToGrid;
  if (typeof showMinimap === 'boolean') applied.showMinimap = showMinimap;
  if (typeof uniformSize === 'boolean') applied.uniformSize = uniformSize;
  if (typeof showStatics === 'boolean') applied.showStatics = showStatics;
  if (typeof easyConnect === 'boolean') applied.easyConnect = easyConnect;
  if (typeof connectionThickness === 'string' && VALID_THICKNESS.has(connectionThickness)) applied.connectionThickness = connectionThickness;
  if (typeof routeMode === 'string' && VALID_ROUTE_MODE.has(routeMode)) applied.routeMode = routeMode;
  if (typeof uiZoom === 'number' && Number.isFinite(uiZoom)) applied.uiZoom = Math.min(1.5, Math.max(0.8, uiZoom));
  if (Array.isArray(panelOrder)) applied.panelOrder = panelOrder;
  publishToUsers([req.session.userId, ...siblings],
    { type: 'prefs.changed', prefs: applied, actor: req.get('x-client-id') ?? null });

  // Keep the session cache in sync so the next /auth/me reflects the change
  // without going back to the DB.
  if (req.session.prefs) {
    if (typeof compactMode === 'boolean') req.session.prefs.compactMode = compactMode;
    if (typeof snapToGrid  === 'boolean') req.session.prefs.snapToGrid  = snapToGrid;
    if (typeof showMinimap === 'boolean') req.session.prefs.showMinimap = showMinimap;
    if (typeof uniformSize === 'boolean') req.session.prefs.uniformSize = uniformSize;
    if (typeof showStatics === 'boolean') req.session.prefs.showStatics = showStatics;
    if (typeof easyConnect === 'boolean') req.session.prefs.easyConnect = easyConnect;
    if (typeof connectionThickness === 'string' && VALID_THICKNESS.has(connectionThickness)) {
      req.session.prefs.connectionThickness = connectionThickness;
    }
    if (typeof routeMode === 'string' && VALID_ROUTE_MODE.has(routeMode)) {
      req.session.prefs.routeMode = routeMode;
    }
    if (typeof uiZoom === 'number' && Number.isFinite(uiZoom)) {
      req.session.prefs.uiZoom = Math.min(1.5, Math.max(0.8, uiZoom));
    }
    if (Array.isArray(panelOrder))        req.session.prefs.panelOrder  = panelOrder as string[];
  }

  res.json({ ok: true });
});

// PATCH /auth/settings — cross-device UI settings stored as JSONB.
// Body: { entries: { [key]: <any JSON> } }. Each key in entries is
// shallow-merged into users.ui_settings via Postgres' `||` operator,
// so unrelated keys are preserved. Allow-list keeps junk out.
const SETTINGS_ALLOWLIST = new Set<string>([
  // The welcome tour was finished or skipped: synced, so a new pilot isn't
  // shown it again on their next device.
  'nexum.tourSeen',
  'nexum.updateHidden',   // admin's update alert, hidden until the next version
  // Activity charts: which are shown, and the order they read in.
  'nexum.activity.showJumps',
  'nexum.activity.showShipKills',
  'nexum.activity.showPodKills',
  'nexum.activity.showNpcKills',
  'nexum.activity.showNpcDelta',
  'nexum.activity.order',
  'nexum.activity.combined',
  'nexum.closestSystems.hiddenHome',
  'nexum.closestSystems.list',
  // Useful Systems: the groups' order, which are open or hidden, the structure
  // kind shown, and the pilot's own folders of systems.
  'nexum.useful.order',
  'nexum.useful.expanded',
  'nexum.useful.hidden',
  'nexum.useful.structureKind',
  'nexum.useful.folders',
  'nexum.closestSystems.allMaps',
  'nexum.killboardIncludeNpc',
  'nexum.killboard.window',
  'nexum.killboard.scope',
  'nexum.timeZone',
  'nexum.mapSidebar.connections',
  'nexum.mapSidebar.export',
  'nexum.mapSidebar.mapOptions',
  'nexum.mapSidebar.proximity',
  'nexum.mapSidebar.route',
  'nexum.mapSidebar.shortcuts',
  'nexum.route.includeThera',
  'nexum.route.includeTurnur',
  'nexum.route.includeWormholes',
  'nexum.route.includeAnsiblex',
  'nexum.route.avoid',
  'nexum.route.avoidEol',
  'nexum.mapSidebar.stale',
  'nexum.mapSidebar.systemOptions',
  'nexum.panel.collapsed.a0',
  'nexum.panel.collapsed.closest',
  'nexum.panel.collapsed.notes',
  'nexum.panel.collapsed.routePlanner',
  'nexum.panel.collapsed.signatures',
  'nexum.panel.collapsed.structures',
  'nexum.panel.collapsed.thera',
  'nexum.panel.collapsed.turnur',
  'nexum.proximityThreshold',
  // Per-event notification channels (Notifications sidebar section). Watchlist
  // sound stays under its original key 'nexum.watchlist.sound' below.
  'nexum.notify.k162.desktop',
  'nexum.notify.k162.sound',
  'nexum.notify.proximity.desktop',
  'nexum.notify.proximity.sound',
  'nexum.notify.watchlist.desktop',
  'nexum.notify.exits.desktop',
  'nexum.notify.volume',
  'nexum.notify.exits.sound',
  // Intel (desktop app): moved here from the app's own settings window.
  'nexum.notify.intel.desktop',
  'nexum.notify.intel.sound',
  'nexum.notify.intel.soundName',
  'nexum.notify.soundsOn',
  'nexum.notify.exitsMinSecurity',
  'nexum.customIntel',
  'nexum.flagPresets',
  'nexum.crossMapSync',
  'nexum.watchlist',
  'nexum.watchlist.sound',
  'nexum.watchlist.panelOpen',
  'nexum.sig.bookmarkFormat',
  'nexum.sig.siteBookmarkFormat',
  'nexum.sig.k162BookmarkFormat',
  'nexum.sig.copyBookmarkOnJump',
  'nexum.sigPane.overwriteOnPaste',
  'nexum.sigPane.overwriteDelay',
  'nexum.anomPane.overwriteOnPaste',
  'nexum.anomPane.overwriteDelay',
  'nexum.sidebar.collapsed',
  'nexum.sidebar.hidden',
  'nexum.systemPanel.hidden',
  'nexum.sidebar.order',
  'nexum.sidebar.side',
  'nexum.staleThresholdH',
  'nexum.trackJumps',
  // Announcer: master switch, voice, and the five per-event toggles. Absent
  // from this list they were dropped here while the endpoint still answered
  // 200 {applied:0}, so they survived only in the browser that set them —
  // every other device kept announcing with the defaults.
  'nexum.announcer.enabled',
  'nexum.announcer.voice',
  'nexum.announcer.ev.connect',
  'nexum.announcer.ev.incursions',
  'nexum.announcer.ev.lawless',
  'nexum.announcer.ev.kills',
  'nexum.announcer.ev.newChain',
  'nexum.announcer.ev.intel',
  'nexum.announcer.ev.watchedAnyRange',
  // The voice's own mute and volume, apart from the alert sounds'.
  'nexum.announcer.voiceOn',
  'nexum.announcer.volume',
  // Whether the one-time "turn the announcer on?" prompt has been answered,
  // so it isn't asked again on another device.
  'nexum.announcer.asked',
  // Connection panel: docked strip vs floating window, and that window's
  // geometry.
  'nexum.connPanel.float',
  'nexum.connPanel.geometry',
  'nexum.connPanel.autoHeight',
  'nexum.connPanel.jumpLogFolded',

  // ── Layout and display ────────────────────────────────────────────────────
  // These were all missing, so they lived only in the browser that set them.
  // That is invisible when it happens -- the PATCH still answers 200 -- which is
  // how the announcer keys above got lost too, and how the presence bug below
  // survived.
  'nexum.a11y.colorVision',
  'nexum.map.homeColor',
  'nexum.map.hereColor',
  'nexum.map.herePulse',
  'nexum.map.homeShape',
  // Appearance (web/src/utils/themes.ts, mapBackground.ts). The background
  // PICTURE is not here: it stays on the device by design.
  'nexum.theme',
  'nexum.customThemes',
  'nexum.themeIntensity',
  'nexum.seasonal',
  'nexum.mapThemes',
  'nexum.map.bgColor',
  'nexum.map.gridColor',
  'nexum.map.showGrid',
  'nexum.map.bgChoice',
  'nexum.map.linkSigIds',
  'nexum.map.confirmKeyDelete',
  'nexum.ui.density',
  // Classic or new settings layout (web/src/settings/layout.ts).
  'nexum.ui.layout',
  'nexum.ui.layoutNoteSeen',
  'nexum.toolbar.order',
  // Which tab the toolbar's Useful Systems / Chain exits popover opens on.
  'nexum.exitsMenu.tab',
  'nexum.minimap.position',
  'nexum.mapSidebar.openSection',
  'nexum.panelSideBySide',
  // How many parallel columns the pane stack is split into, and which column
  // each pane sits in. A layout choice rather than a pixel size, so unlike
  // panelHeight/panelInfoWidth these do belong across devices.
  'nexum.systemPanel.columns',
  'nexum.panelColumns',
  'nexum.panelColumns.widths',
  'nexum.floatingPanels',
  'nexum.floatingPanelsLast',
  'nexum.sigPane.hiddenCols',
  'nexum.sigPane.colWidths',
  'nexum.sigPane.typeIcons',
  'nexum.anomPane.hiddenCols',
  'nexum.anomPane.colWidths',
  'nexum.watchlist.collapsedGroups',
  'nexum.fleet.showMembers',
  'nexum.fleet.sortBy',
  'nexum.fleet.sortDir',

  // ── Map behaviour ─────────────────────────────────────────────────────────
  'nexum.map.heatmap',
  'nexum.map.heatIntensity',
  'nexum.map.placement',
  'nexum.map.placementPattern',
  'nexum.map.placeByStars',
  'nexum.routePlanner.routing',
  'nexum.routePlanner.theraTurnur',
  'nexum.routePlanner.wormholes',
  'nexum.routePlanner.dangerWeight',
  'nexum.route.dangerWeight',
  'nexum.map.centerOnJump',
  'nexum.map.followAnyJump',
  'nexum.map.centerOnSelect',
  'nexum.map.invertZoom',
  'nexum.map.showUndivedWh',
  'nexum.map.showRegionBorders',
  'nexum.tracking.skipKspace',
  'nexum.skipDeleteConfirm',
  // Ask before pasting a scan that matches none of the system's signatures.
  'nexum.sigPane.confirmMismatch',
  'nexum.roller',

  // ── Jump planner: the pilot's own skills and preferences ──────────────────
  // Per-pilot by nature, and they follow the pilot between devices. (They are
  // deliberately excluded from org defaults -- one person's skills would give
  // everyone else wrong range and fuel figures.)
  'nexum.jump.jdc',
  'nexum.jump.jf',
  'nexum.jump.jfc',
  'nexum.jump.planShip',
  'nexum.jump.preferLevel',
  'nexum.jump.regionalGates',

  // ── Account / privacy ─────────────────────────────────────────────────────
  'nexum.account.showOnMap',
  // Not merely unsynced: the server itself reads this key out of ui_settings to
  // decide whether to hide a pilot from the map (see the presence filter in
  // routes/character.ts). Being absent here meant the PATCH discarded it, so the
  // column could only ever read 'false' and "hide me" silently did nothing.
  'nexum.presence.hidden',

  // ── Pilot tracking (Intel panel): who the pilot watches, which one the map
  // heatmap shows, and which map's sightings to show. Per-pilot.
  'nexum.pilots.watched',
  'nexum.pilots.highlight',
  'nexum.pilots.heatPilot',
  'nexum.pilots.mapFilter',
]);

// Allowed key PREFIXES, for settings whose keys are generated rather than
// written out -- a collapsed flag per panel id, per system-info section. Listing
// the ids instead means the list silently drifts every time one is added, which
// is exactly what happened to the panel-collapsed keys: seven were enumerated
// and the rest never synced.
const SETTINGS_ALLOWED_PREFIXES = [
  'nexum.panel.collapsed.',
  'nexum.sysinfo.collapse.',
];

export function settingAllowed(key: string): boolean {
  return SETTINGS_ALLOWLIST.has(key)
    || SETTINGS_ALLOWED_PREFIXES.some((p) => key.startsWith(p));
}

// Deliberately NOT synced, so the reasoning survives the next audit:
//   nexum.xpoll.*                      cross-tab poll cache, not a preference
//   nexum.sidebar.width, panelHeight,
//   panelInfoWidth/Collapsed,
//   panelSideWidth, notesEditorHeight  pixel sizes; a 27-inch layout is wrong
//                                      on a laptop
//   nexum.lastMapId, last_character,
//   lastActivity, eveStatus            per-device session state and caches
//   nexum.seenMapHint,
//   proximityOptInAsked                one-shot prompts, per-device
//   nexum.lang                         owned by the i18next language detector

// Generous by design: a real account carries well under a hundred keys and a
// few KB. These exist to stop unbounded growth, not to ration normal use.
const MAX_SETTING_KEYS  = 500;
const MAX_SETTINGS_BYTES = 256 * 1024;

authRouter.patch('/settings', async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Not authenticated' }); return; }
  const body = req.body as { entries?: Record<string, unknown> };
  const entries = body?.entries;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    res.status(400).json({ error: 'entries must be an object' });
    return;
  }
  const filtered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entries)) {
    if (settingAllowed(k)) filtered[k] = v;
  }
  if (Object.keys(filtered).length === 0) {
    res.json({ ok: true, applied: 0 });
    return;
  }
  // Caps on the stored blob. Two of the allowed PREFIXES match any suffix, so
  // without a limit a signed-in account can grow its own ui_settings without
  // bound — and ui_settings is read on every session hydrate, so the cost of a
  // bloated row lands on every page load.
  //
  // Checked on the POST-MERGE value inside the UPDATE rather than in JS first:
  // two concurrent PATCHes would each pass a read-then-write check and both
  // write. Testing the merged result also means changing a key you already
  // have always succeeds (the count does not grow), and shrinking a value
  // always succeeds, so the cap restricts growth rather than locking the
  // account out of its own settings.
  const capped = await db.query(
    `UPDATE users
        SET ui_settings = ui_settings || $1::jsonb, updated_at = NOW(), settings_updated_at = NOW()
      WHERE id = $2
        AND (SELECT count(*) FROM jsonb_object_keys(ui_settings || $1::jsonb)) <= $3
        AND length((ui_settings || $1::jsonb)::text) <= $4
      RETURNING 1`,
    [JSON.stringify(filtered), req.session.userId, MAX_SETTING_KEYS, MAX_SETTINGS_BYTES],
  );
  if (capped.rowCount === 0) {
    // Nothing was written. Say so plainly rather than reporting success, or
    // the client keeps a value the server does not have.
    res.status(413).json({
      error: 'settings_too_large',
      message: `Settings are limited to ${MAX_SETTING_KEYS} keys and ${Math.floor(MAX_SETTINGS_BYTES / 1024)} KB.`,
    });
    return;
  }
  // Keep the session cache in sync so /auth/me on the same session sees
  // the same data without a DB round-trip.
  if (req.session.prefs) {
    req.session.prefs.uiSettings = { ...(req.session.prefs.uiSettings ?? {}), ...filtered };
  }
  // Shared settings: copy to every linked character (jump skills excepted),
  // under the same caps -- a sibling already at the cap just misses the change.
  // Then push to the open tabs: all of it to this character's other tabs, the
  // shared part to the siblings'.
  const actor = req.get('x-client-id') ?? null;
  const siblings = await settingsSiblings(req.session.userId);
  const shared = shareableEntries(filtered);
  if (siblings.length && Object.keys(shared).length) {
    await db.query(
      `UPDATE users
          SET ui_settings = ui_settings || $1::jsonb, updated_at = NOW()
        WHERE id = ANY($2::int[])
          AND (SELECT count(*) FROM jsonb_object_keys(ui_settings || $1::jsonb)) <= $3
          AND length((ui_settings || $1::jsonb)::text) <= $4`,
      [JSON.stringify(shared), siblings, MAX_SETTING_KEYS, MAX_SETTINGS_BYTES],
    );
    publishToUsers(siblings, { type: 'settings.changed', entries: shared, actor });
  }
  publishToUsers([req.session.userId], { type: 'settings.changed', entries: filtered, actor });
  res.json({ ok: true, applied: Object.keys(filtered).length });
});

// PUT /auth/share-settings -- turn shared settings on or off for the signed-in
// account. Turning it on starts every linked character from the most recently
// changed settings; every open tab of the account then reloads its settings.
authRouter.put('/share-settings', async (req, res) => {
  if (!req.session.userId) { res.status(401).json({ error: 'Not authenticated' }); return; }
  const { enabled } = req.body as { enabled?: unknown };
  if (typeof enabled !== 'boolean') { res.status(400).json({ error: 'enabled must be a boolean' }); return; }
  const ownerId = await ensureOwnerId(req);
  if (ownerId == null) { res.status(401).json({ error: 'Not authenticated' }); return; }
  try {
    const ids = await setShareSettings(ownerId, enabled);
    if (enabled) publishToUsers(ids, { type: 'settings.resync', actor: req.get('x-client-id') ?? null });
    res.json({ ok: true, enabled });
  } catch (err) {
    log.error('share-settings failed:', err);
    res.status(500).json({ error: 'Failed to update' });
  }
});
