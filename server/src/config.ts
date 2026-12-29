import { createHash, randomBytes } from 'node:crypto';

// Comma-separated list of positive integer IDs from an env value (CORP_ID,
// ALLIANCE_ID). Blanks and non-positive/non-integer entries are dropped.
function parseIdList(raw: string | undefined): number[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => parseInt(s, 10))
    .filter((n) => Number.isInteger(n) && n > 0);
}

// Boolean env flag — 1 / true / yes (case-insensitive), else false.
function parseBool(raw: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(raw ?? '');
}

// Bounded integer env with a default and minimum; falls back to `def` when
// unset/NaN/out of range.
function intEnv(raw: string | undefined, def: number, min = 0): number {
  const n = parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n >= min ? n : def;
}

// CORP_ID accepts a comma-separated list of corporation IDs. Any member of
// any listed corp is allowed to log in.
const CORP_IDS: number[] = parseIdList(process.env.CORP_ID);

// ALLIANCE_ID accepts a comma-separated list of alliance IDs, mirroring
// CORP_ID. Any member of any listed alliance is allowed to log in, and the
// list doubles as the coalition set for alliance-map sharing. Lets a whole
// alliance be permitted without enumerating every member corp.
const ALLIANCE_IDS: number[] = parseIdList(process.env.ALLIANCE_ID);

const ADMIN_CHAR_ID = process.env.ADMIN_CHAR_ID ? parseInt(process.env.ADMIN_CHAR_ID, 10) : null;
const REPORTS_CHAR_ID = process.env.RV_REPORT_ID ? parseInt(process.env.RV_REPORT_ID, 10) : null;
const CORP_MAP_TIME = parseInt(process.env.CORP_MAP_TIME ?? '30', 10);

// How many reverse proxies sit in front of the app, for Express's `trust proxy`.
// It decides which X-Forwarded-For entry is taken as the client, so getting it
// wrong is not cosmetic: too low and every request resolves to a proxy's own
// address, collapsing all IP-keyed rate limits into one shared bucket.
//   1 = the shipped compose (nginx -> server)
//   2 = behind Traefik as well (Traefik -> nginx -> server)
// Raise it by one for each additional proxy you put in front.
const TRUST_PROXY_RAW = parseInt(process.env.TRUST_PROXY ?? '1', 10);
const TRUST_PROXY = Number.isInteger(TRUST_PROXY_RAW) && TRUST_PROXY_RAW >= 0 ? TRUST_PROXY_RAW : 1;

// Role a NEW user is created with on a restricted (corp/alliance) instance.
// Existing users keep whatever role they already have. Deliberately limited to
// the non-admin tiers so a deployment can start members above 'readonly' — but
// can NEVER auto-mint admins here; 'admin' / 'alliance_admin' must always be
// granted per-user by an admin. Anything unknown or disallowed falls back to
// the safe 'readonly' default.
//
// 'contributor' belongs here and was missing: it is the tier BELOW 'edit' (it
// can log signatures, anomalies and structures but not reshape the map), and it
// is already a valid role everywhere else — the invite flow accepts it, the
// access_grants CHECK lists it, and admins can assign it by hand. Leaving it out
// meant DEFAULT_USER_ROLE=contributor silently admitted everyone as 'readonly',
// with only a boot-time warning an operator was unlikely to see.
export const DEFAULT_ROLE_CHOICES = ['readonly', 'contributor', 'edit', 'full'] as const;
type DefaultRole = (typeof DEFAULT_ROLE_CHOICES)[number];
export function parseDefaultRole(raw: string | undefined): DefaultRole {
  const v = (raw ?? '').trim().toLowerCase();
  if ((DEFAULT_ROLE_CHOICES as readonly string[]).includes(v)) return v as DefaultRole;
  if (v) console.warn(`DEFAULT_USER_ROLE="${raw}" is not one of ${DEFAULT_ROLE_CHOICES.join(', ')} — new users will default to 'readonly'`);
  return 'readonly';
}
const DEFAULT_USER_ROLE = parseDefaultRole(process.env.DEFAULT_USER_ROLE);

// The role every login gets on an OPEN install (no CORP_ID / ALLIANCE_ID).
// 'admin' (the default, as before) suits a private install for you and your
// friends. A public install sets 'full': only ADMIN_CHAR_ID is an admin, and
// admins left over from before are lowered at startup (services/openRoles.ts).
function parseOpenRole(raw: string | undefined): 'admin' | 'full' {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === '' || v === 'admin') return 'admin';
  if (v === 'full') return 'full';
  console.warn(`OPEN_LOGIN_ROLE="${raw}" is not 'admin' or 'full', using 'admin'`);
  return 'admin';
}
const OPEN_LOGIN_ROLE = parseOpenRole(process.env.OPEN_LOGIN_ROLE);

// When true, every member of any listed corp can see every corp map regardless
// of which corp created it. When false (default), corp maps are visible only
// to members of the corp that created them — Corp A's chain is invisible to
// Corp B even if they share the deployment.
const CORP_MAP_SHARED = parseBool(process.env.CORP_MAP_SHARED);

// Alliance-map counterpart of CORP_MAP_SHARED. When true, every member of any
// listed alliance sees every alliance map (coalition mode). When false
// (default), an alliance map is visible only to members of the alliance that
// owns it.
const ALLIANCE_MAP_SHARED = parseBool(process.env.ALLIANCE_MAP_SHARED);

// Kill switch for the inbound external read API (/api/v1 — the Bearer-key REST
// + SSE surface external clients use to read maps/systems/signatures). Default
// false (API enabled). Set DISABLE_EXTERNAL_API=true to turn it off entirely,
// without having to revoke every issued key. Does not affect the app's own
// same-origin API or outbound integrations (Discord / webhooks).
const EXTERNAL_API_DISABLED = parseBool(process.env.DISABLE_EXTERNAL_API);

// A restricted (non-solo) deployment — corp OR alliance gated — needs a
// bootstrap admin so someone can always administer it.
if ((CORP_IDS.length > 0 || ALLIANCE_IDS.length > 0) && ADMIN_CHAR_ID === null) {
  console.error('FATAL: CORP_ID / ALLIANCE_ID is set but ADMIN_CHAR_ID is missing');
  process.exit(1);
}

// Daily SDE auto-update. On by default — the server checks once a day for a new
// CCP SDE build and re-seeds only if it changed. Disable with SDE_AUTO_UPDATE=0.
// SDE_CHECK_UTC (HH:MM, default 11:30) is when to check: EVE downtime is 11:00
// UTC and CCP publishes the export shortly after, so we look a little later.
const SDE_AUTO_UPDATE = !/^(0|false|no|off)$/i.test(process.env.SDE_AUTO_UPDATE ?? '');

// Seed a starter "Demo Map" on a user's first login. On by default (preserves
// existing behaviour); set INCLUDE_DEMO_MAP=0/false/no/off to give new users a
// blank canvas instead.
const INCLUDE_DEMO_MAP = !/^(0|false|no|off)$/i.test(process.env.INCLUDE_DEMO_MAP ?? '');
const SDE_CHECK_UTC   = /^\d{1,2}:\d{2}$/.test(process.env.SDE_CHECK_UTC ?? '')
  ? process.env.SDE_CHECK_UTC!
  : '11:30';

const isProd = process.env.NODE_ENV === 'production';
const isDev  = process.env.NODE_ENV === 'development';

// Session secret must be explicitly set unless we're explicitly in development
// — the guessable dev fallback below is a session-forgery risk, so it must
// never apply just because NODE_ENV happens to be unset on a real deployment.
if (!isDev && !process.env.SESSION_SECRET) {
  console.error('FATAL: SESSION_SECRET must be set (NODE_ENV is not "development")');
  process.exit(1);
}

// FRONTEND_URL builds post-login redirects and seeds the CSRF origin check, so
// a malformed value would silently break auth / weaken that check. Validate the
// effective value (default is the local dev URL) before anything uses it.
if (!URL.canParse(process.env.FRONTEND_URL ?? 'http://localhost:5174')) {
  console.error('FATAL: FRONTEND_URL is not a valid URL');
  process.exit(1);
}

if (isProd && !process.env.EVE_CLIENT_ID) {
  console.error('FATAL: EVE_CLIENT_ID must be set in production');
  process.exit(1);
}

if (isProd && !process.env.EVE_CLIENT_SECRET) {
  console.error('FATAL: EVE_CLIENT_SECRET must be set in production');
  process.exit(1);
}

// AES-256 needs a 32-byte key. Accept any non-empty string from the env
// and derive a deterministic 32-byte key from it via SHA-256. The one
// special case is "exactly 64 hex characters" — those are used verbatim
// so deployments that previously ran `openssl rand -hex 32` keep the
// same key bytes and existing encrypted tokens still decrypt.

const TOKEN_ENC_RAW = process.env.TOKEN_ENCRYPTION_KEY;
if (!TOKEN_ENC_RAW) {
  console.error('FATAL: TOKEN_ENCRYPTION_KEY must be set (any non-empty string is accepted)');
  process.exit(1);
}
const HEX_64 = /^[0-9a-fA-F]{64}$/;
const isHex64Key = HEX_64.test(TOKEN_ENC_RAW);
// A short passphrase SHA-256s into a low-entropy, brute-forceable key that
// protects every stored EVE refresh token. The strong form is 64 hex chars
// (`openssl rand -hex 32`). We only WARN about weaker keys — never refuse to
// boot — so self-hosted deployments that already run with a short passphrase
// keep starting. Operators are nudged to upgrade but not locked out.
if (!isHex64Key && TOKEN_ENC_RAW.length < 32) {
  console.warn('WARNING: TOKEN_ENCRYPTION_KEY is weak — for stronger token encryption use 64 hex chars (openssl rand -hex 32) or at least a 32-character passphrase');
}
const tokenEncryptionKey = isHex64Key
  ? TOKEN_ENC_RAW.toLowerCase()
  : createHash('sha256').update(TOKEN_ENC_RAW).digest('hex');

// Anonymous deployment ping. ON by default; NEXUM_TELEMETRY=0 (or false / no /
// off) turns it off. Once a day the server sends the app version, a random
// per-instance id and aggregate counts (maps, users, active users, which
// features are in use) so the project can see how many people use Nexum,
// self-hosted installs included. No names, ids, map contents or IPs.
// NEXUM_TELEMETRY_URL points it at another collector.
const TELEMETRY_ENABLED = !/^(0|false|no|off)$/i.test((process.env.NEXUM_TELEMETRY ?? '').trim());
const TELEMETRY_URL = process.env.NEXUM_TELEMETRY_URL?.trim() || 'https://eve-nexum.com/api/telemetry';

export const config = {
  corpMode:            CORP_IDS.length > 0,
  corpIds:             CORP_IDS,
  corpMapShared:       CORP_MAP_SHARED,
  allianceMode:        ALLIANCE_IDS.length > 0,
  allianceIds:         ALLIANCE_IDS,
  allianceMapShared:   ALLIANCE_MAP_SHARED,
  // Kill switch for the inbound external read API (/api/v1). Default off.
  externalApiDisabled: EXTERNAL_API_DISABLED,
  // True for any non-solo deployment (corp- or alliance-gated). Drives role
  // enforcement, map scoping and the idle-map sweep — everything that must be
  // OFF in a wide-open solo install but ON the moment logins are restricted.
  restrictedMode:      CORP_IDS.length > 0 || ALLIANCE_IDS.length > 0,
  adminCharId:         ADMIN_CHAR_ID,
  // Role new users start at on a restricted instance (default 'readonly').
  defaultUserRole:     DEFAULT_USER_ROLE,
  openLoginRole:       OPEN_LOGIN_ROLE,
  reportsCharId:       REPORTS_CHAR_ID && Number.isInteger(REPORTS_CHAR_ID) && REPORTS_CHAR_ID > 0 ? REPORTS_CHAR_ID : null,
  corpMapExpireDays:   CORP_MAP_TIME,
  trustProxy:          TRUST_PROXY,
  maxUserMaps:         parseInt(process.env.MAX_USER_MAPS ?? '5', 10),
  maxCorpMaps:         parseInt(process.env.MAX_CORP_MAPS ?? '5', 10),
  maxAllianceMaps:     parseInt(process.env.MAX_ALLIANCE_MAPS ?? '5', 10),
  // Background last-known-location poller (multi-account). 0 / unset = disabled
  // (opt-in at the deployment level). When > 0, every linked character's
  // last_known_system is refreshed from ESI on this cadence so positions stay
  // current without anyone being logged into Nexum.
  locationPollMinutes: Math.max(0, parseInt(process.env.LOCATION_POLL_MINUTES ?? '0', 10) || 0),
  // Opt-in, and it MUST default off. Requesting a scope the deployment's EVE
  // application doesn't have makes SSO reject the whole authorize request with
  // invalid_scope — every login fails, not just the feature. So an upgrade can
  // never start asking for this on its own; an operator enables it on their EVE
  // app first, then sets this. Everything that uses clone data degrades to the
  // pre-existing behaviour while it's off.
  cloneScope: /^(1|true|yes|on)$/i.test(process.env.ESI_CLONES_SCOPE ?? ''),

  // ── Which ESI scopes a login asks for ─────────────────────────────────────
  // 'all' (the default, and anything unrecognised): every login asks for every
  // scope, exactly as before this setting existed. 'choice': the login shows a
  // picker and pilots untick the optional groups they don't want. See
  // services/ssoScopes.ts.
  ssoScopesMode: (process.env.SSO_SCOPES_MODE ?? '').trim().toLowerCase() === 'choice'
    ? 'choice' as const : 'all' as const,
  // In 'choice' mode, the groups pilots may untick (comma list of group ids).
  // Unset = every optional group. A group not listed stays mandatory, e.g. a
  // corp that relies on standings-based access keeps orgStandings required.
  ssoOptionalGroups: process.env.SSO_OPTIONAL_GROUPS == null || process.env.SSO_OPTIONAL_GROUPS.trim() === ''
    ? null
    : process.env.SSO_OPTIONAL_GROUPS.split(',').map((g) => g.trim()).filter(Boolean),

  // ── ISK for extra maps (unrestricted installs only) ─────────────────────────
  // Lets a public deployment hand out extra PERSONAL maps in exchange for an
  // in-game ISK donation: the nominated corporation's wallet journal is polled,
  // `player_donation` entries are matched to the donor's account, and their map
  // cap rises. See services/iskDonations.ts.
  //
  // OFF by default, and hard-gated to unrestricted installs on top of the flag —
  // a corp or alliance deployment manages its own limits and must never be shown
  // any of this, however the env is set.
  //
  // Reading a corp wallet needs esi-wallet.read_corporation_wallets.v1 AND the
  // in-game Accountant / Junior_Accountant role, so it runs on ONE operator
  // token obtained through its own admin-only OAuth flow. That scope is
  // deliberately kept out of the normal login scopes: asking every user for
  // wallet access would be indefensible, and if the EVE application didn't have
  // the scope yet it would fail EVERY login with invalid_scope, not just this.
  iskMaps: {
    enabled:      /^(1|true|yes|on)$/i.test(process.env.ISK_MAPS_ENABLED ?? '')
                  && CORP_IDS.length === 0 && ALLIANCE_IDS.length === 0,
    // Corporation that receives donations, and the character whose token reads
    // its journal. The reader is pinned by id so the admin OAuth flow can refuse
    // to store a token for anyone else.
    corpId:       intEnv(process.env.ISK_MAPS_CORP_ID, 0),
    readerCharId: intEnv(process.env.ISK_MAPS_READER_CHAR_ID, 0),
    // Wallet division to read. Player donations land in division 1 (master).
    division:     intEnv(process.env.ISK_MAPS_DIVISION, 1, 1),
    // ISK per grant, and maps per grant. Entitlement accumulates rather than
    // counting donations, so 300m + 200m earns a grant and 1b earns two.
    priceIsk:     Math.max(1, Number(process.env.ISK_MAPS_PRICE ?? 500_000_000)),
    mapsPerGrant: intEnv(process.env.ISK_MAPS_PER_GRANT, 5, 1),
    // Poll cadence. ESI caches the journal for an hour, so anything under that
    // re-reads the same page; 15 minutes just keeps the lag after the cache
    // expires short. The corp-wallet rate limit is 300 per 15 min.
    pollMinutes:  intEnv(process.env.ISK_MAPS_POLL_MINUTES, 15, 1),
  },
  // ── Corp adverts (unrestricted installs only) ───────────────────────────────
  // A banner, bottom right of the map, that cycles paid corp adverts (one a
  // minute) with "how to advertise here" at least every third slot. A corp
  // buys ADS_DAYS of adverts per ADS_PRICE paid from its corp wallet to the
  // ISK-for-maps corp; the ISK-for-maps wallet reader spots the transfer, so
  // this needs ISK_MAPS_ENABLED and its reader as well. OFF by default and
  // never on a corp or alliance install, however the env is set.
  ads: {
    enabled:  /^(1|true|yes|on)$/i.test(process.env.ADS_ENABLED ?? '')
              && CORP_IDS.length === 0 && ALLIANCE_IDS.length === 0,
    priceIsk: Math.max(1, Number(process.env.ADS_PRICE ?? 500_000_000)),
    days:     intEnv(process.env.ADS_DAYS, 30, 1),
    // A pilot can hide the adverts for their whole account: each
    // ADS_FREE_PRICE donated (from their own wallet, with "Hide adverts" chosen
    // in nexum first) buys ADS_FREE_DAYS.
    freePriceIsk: Math.max(1, Number(process.env.ADS_FREE_PRICE ?? 100_000_000)),
    freeDays:     intEnv(process.env.ADS_FREE_DAYS, 30, 1),
    // Most corp adverts in the rotation at once. More corps wait in a queue,
    // and their paid days only start counting when they get a spot.
    maxLive:      intEnv(process.env.ADS_MAX_LIVE, 10, 1),
  },
  // Cadence (minutes) of the login-access re-validation sweep, which evicts live
  // sessions the current gate no longer permits (standings toggled off/tightened,
  // a standing drifting below threshold, or leaving an admitted corp). Restricted
  // deployments only. Default 60; set to 0 to disable the periodic sweep (an
  // admin settings change still sweeps immediately).
  accessRevalidateMinutes: intEnv(process.env.ACCESS_REVALIDATE_MINUTES, 60),
  // Cadence (minutes) of the lazy wormhole-removal sweep, which deletes aged-out
  // WH sigs (and quarantines the connections they backed) on maps that have
  // opted in. Default 15; set to 0 to disable the sweep globally.
  lazyWhSweepMinutes:  intEnv(process.env.LAZY_WH_SWEEP_MINUTES, 15),
  // How long a quarantined connection stays on the map before the lazy sweep
  // deletes it. Only applies to maps with auto-removal on. 0 disables the
  // deletion, leaving the old behaviour: greyed out, kept until removed by hand.
  brokenConnRemoveHours: intEnv(process.env.BROKEN_CONN_REMOVE_HOURS, 3),
  // Cadence (minutes) of the connection-lifetime sweep, which re-buckets each
  // wormhole connection's time status (fresh / <1d / <4h / <1h / expired) from
  // its age so holes visibly decay on their own. Default 60; 0 disables it.
  connLifetimeSweepMinutes: intEnv(process.env.CONN_LIFETIME_SWEEP_MINUTES, 60),
  sdeAutoUpdate:       SDE_AUTO_UPDATE,
  sdeCheckUtc:         SDE_CHECK_UTC,
  includeDemoMap:      INCLUDE_DEMO_MAP,
  // Minutes without interaction before the UI pauses on the lock screen
  // (which also stops the idle tab's ESI location polling). Default 30;
  // 0 = never lock. Instance-wide, for self-hosters: no per-pilot setting.
  idleLockMinutes:     intEnv(process.env.IDLE_LOCK_MINUTES, 30),
  telemetry:           { enabled: TELEMETRY_ENABLED, url: TELEMETRY_URL },
  // Live kill flagging. OFF by default (KILL_FEED=1 to opt in) — when enabled a
  // single server-side consumer reads zKillboard's R2Z2 ephemeral feed and flags
  // recent high-value kills on systems currently shown on live maps, pushed over
  // the SSE stream. `contact` builds the zKill User-Agent (fair-use requires a
  // reachable contact; a blank UA is Cloudflare-blocked). `minValueIsk` filters
  // out low-value noise; `recentSeconds` is how long a flag lives.
  killFeed: {
    enabled:       parseBool(process.env.KILL_FEED),
    contact:       process.env.KILL_FEED_CONTACT?.trim() || 'gq@area404.org',
    minValueIsk:   intEnv(process.env.KILL_FEED_MIN_ISK, 50_000_000),
    recentSeconds: intEnv(process.env.KILL_FEED_RECENT_SECONDS, 900),
    // How late a killmail may arrive (killmail time -> receipt) and still flash
    // nodes / post to Discord. zKill routinely delivers 15+ min late, but a feed
    // catch-up can replay kills hours old; those go to the log/buffer only.
    maxLagSeconds: intEnv(process.env.KILL_FEED_MAX_LAG_SECONDS, 3_600), // 1h
    // How far back the kill-log backfill looks (seconds) — i.e. how long the
    // in-memory kill buffer retains kills. Longer = more history in the log.
    backfillSeconds: intEnv(process.env.KILL_FEED_BACKFILL_SECONDS, 10_800), // 3h
    // Rolling window (seconds) the activity heatmap counts live kills over. The
    // feed's per-system count overrides ESI's hourly snapshot (never sums), so
    // the heatmap is near-real-time and covers J-space (which ESI omits).
    // ~matches ESI's hourly cadence. Only used when the feed is enabled.
    heatWindowSeconds: intEnv(process.env.KILL_FEED_HEAT_WINDOW_SECONDS, 3_600), // 60m
  },
  // Required in non-dev (guarded above). The dev fallback is randomised per
  // boot rather than a known literal, so a dev instance accidentally exposed
  // can't have its sessions forged with a guessable secret (sessions just
  // don't survive a restart in dev, which is fine).
  sessionSecret:       process.env.SESSION_SECRET ?? randomBytes(32).toString('hex'),
  tokenEncryptionKey,
  isProd,
} as const;
