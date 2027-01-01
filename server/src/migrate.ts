import { db } from './db.js';
import { encryptToken, isEncrypted } from './utils/tokenCrypto.js';

// One-shot pass that re-encrypts any plaintext OAuth tokens left in the
// `users` table. Idempotent: rows already prefixed with `enc:v1:` are
// skipped. Safe to run on every boot.
async function encryptLegacyTokens() {
  const { rows } = await db.query<{ id: number; access_token: string | null; refresh_token: string | null }>(
    `SELECT id, access_token, refresh_token FROM users
     WHERE (access_token IS NOT NULL AND access_token NOT LIKE 'enc:v1:%')
        OR (refresh_token IS NOT NULL AND refresh_token NOT LIKE 'enc:v1:%')`,
  );
  if (!rows.length) return;
  for (const row of rows) {
    const at = row.access_token && !isEncrypted(row.access_token)  ? encryptToken(row.access_token)  : row.access_token;
    const rt = row.refresh_token && !isEncrypted(row.refresh_token) ? encryptToken(row.refresh_token) : row.refresh_token;
    await db.query(`UPDATE users SET access_token = $1, refresh_token = $2 WHERE id = $3`, [at, rt, row.id]);
  }
  console.log(`Encrypted OAuth tokens for ${rows.length} legacy user row(s)`);
}

// One-shot pass that makes existing map systems agree with the SDE. Idempotent
// and self-limiting — both statements only match rows that are still wrong, so
// after the first boot they update nothing and stay silent. Safe on a database
// with no SDE seeded: every join simply finds nothing.
//
// This lives here rather than in scripts/backfill-system-facts.ts because
// deployments are docker builds — nobody runs a manual script inside a
// container, and self-hosters would never see one. The script remains for
// inspecting a database on demand — it dry-runs by default and also reports
// connections whose jump type the SDE contradicts, which this pass leaves
// alone.
async function syncSystemFactsFromSde() {
  // solar_systems is created by the SDE importer (setup-db), NOT by migrate, so
  // on a database that has never imported it the table simply isn't there —
  // a fresh self-host, and the integration-test databases. Querying it anyway
  // throws 42P01 and takes the whole migration (and the server start) with it.
  const { rows: [sde] } = await db.query<{ present: boolean }>(
    `SELECT to_regclass('public.solar_systems') IS NOT NULL AS present`);
  if (!sde?.present) return;

  // Sorted so a difference in order alone doesn't count as drift.
  const sorted = (col: string) =>
    `COALESCE((SELECT array_agg(x ORDER BY x) FROM unnest(${col}) x), '{}')`;

  // J-code nodes stored with no eve_system_id — the old hardcoded starter map
  // wrote thousands of them. Detached placeholders: no routing, no ESI identity,
  // and whatever statics the seeder happened to carry. Only ^J\d{6}$ names are
  // matched: a J-code is unambiguous, whereas resolving arbitrary names risks
  // re-pointing a custom node someone named after a real system.
  //
  // map_systems is unique on (map_id, eve_system_id), so rows whose map already
  // holds that system are left alone, and where several rows in one map would
  // resolve to the same system only the oldest is taken.
  const resolved = await db.query(`
    UPDATE map_systems ms
       SET eve_system_id = c.eve_id,
           system_class  = c.class,
           effect        = c.effect,
           statics       = c.statics
      FROM (
        SELECT ms2.id,
               ss.id AS eve_id,
               ss.class,
               COALESCE(ss.effect, 'none') AS effect,
               COALESCE(ss.statics, '{}')  AS statics,
               ROW_NUMBER() OVER (PARTITION BY ms2.map_id, ss.id
                                  ORDER BY ms2.created_at, ms2.id) AS rn
          FROM map_systems ms2
          JOIN solar_systems ss ON ss.name = ms2.name
         WHERE ms2.eve_system_id IS NULL
           AND ms2.name ~ '^J[0-9]{6}$'
           AND NOT EXISTS (SELECT 1 FROM map_systems x
                            WHERE x.map_id = ms2.map_id AND x.eve_system_id = ss.id)
      ) c
     WHERE ms.id = c.id AND c.rn = 1`);
  if ((resolved.rowCount ?? 0) > 0) {
    console.log(`Resolved ${resolved.rowCount} placeholder wormhole system(s) to their real system`);
  }

  // Systems that resolve to a real one but disagree with it — class, effect or
  // statics typed over before those fields became SDE-derived.
  const resynced = await db.query(`
    UPDATE map_systems ms
       SET system_class = ss.class,
           effect       = COALESCE(ss.effect, 'none'),
           statics      = COALESCE(ss.statics, '{}')
      FROM solar_systems ss
     WHERE ss.id = ms.eve_system_id
       AND (upper(ms.system_class) IS DISTINCT FROM upper(ss.class)
         OR COALESCE(ms.effect, 'none') IS DISTINCT FROM COALESCE(ss.effect, 'none')
         OR ${sorted('ms.statics')} IS DISTINCT FROM ${sorted('ss.statics')})`);
  if ((resynced.rowCount ?? 0) > 0) {
    console.log(`Re-synced ${resynced.rowCount} map system(s) to the SDE`);
  }

}

export async function migrate() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      id               SERIAL      PRIMARY KEY,
      character_id     BIGINT      UNIQUE NOT NULL,
      character_name   TEXT        NOT NULL,
      access_token     TEXT,
      refresh_token    TEXT,
      token_expires_at TIMESTAMPTZ,
      compact_mode     BOOLEAN     NOT NULL DEFAULT FALSE,
      snap_to_grid     BOOLEAN     NOT NULL DEFAULT FALSE,
      show_minimap     BOOLEAN     NOT NULL DEFAULT TRUE,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS compact_mode  BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS snap_to_grid  BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS show_minimap  BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS uniform_size  BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS easy_connect  BOOLEAN NOT NULL DEFAULT FALSE;

    -- One-time: uniform_size shipped with a FALSE default originally;
    -- product decision later was that ON should be the out-of-the-box
    -- behaviour. Flip every existing FALSE row to TRUE and update the
    -- column default. Idempotent via the column-default sentinel: once
    -- the default is already TRUE, the inner block is skipped, so a user
    -- who later toggles OFF stays OFF.
    DO $uniform$
    BEGIN
      IF (SELECT column_default FROM information_schema.columns
           WHERE table_name = 'users' AND column_name = 'uniform_size') = 'false' THEN
        UPDATE users SET uniform_size = TRUE WHERE uniform_size = FALSE;
        ALTER TABLE users ALTER COLUMN uniform_size SET DEFAULT TRUE;
      END IF;
    END
    $uniform$;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS show_statics  BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS connection_thickness TEXT NOT NULL DEFAULT 'standard';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS route_mode           TEXT NOT NULL DEFAULT 'shortest';
    -- route_include_bridges backed the removed Ansiblex jump-bridge routing.
    ALTER TABLE users DROP COLUMN IF EXISTS route_include_bridges;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS ui_zoom NUMERIC(3,2) NOT NULL DEFAULT 1.00;

    -- Cross-device UI settings (sidebar order, panel collapsed states,
    -- closestSystems list, etc). One opaque JSONB blob so we do not add
    -- a column per setting. Client-side useUserSetting(key, default)
    -- hook reads from /auth/me and PATCHes via /auth/settings.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS ui_settings JSONB NOT NULL DEFAULT '{}'::jsonb;

    -- Removed: ansiblex_bridges backed the Ansiblex jump-bridge routing,
    -- which was derived from the (also removed) structure auto-discovery.
    DROP TABLE IF EXISTS ansiblex_bridges;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS panel_order   TEXT[]  NOT NULL DEFAULT '{notes,signatures,structures,npcStations}';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS role          TEXT    NOT NULL DEFAULT 'readonly';
    UPDATE users SET role = 'readonly' WHERE role = 'standard';
    -- Multi-corp + new role model: 'member' (old trusted role) → 'full' (can
    -- create / delete maps). New roles 'edit' (per-system edits only) and
    -- 'readonly' remain. 'admin' is unchanged.
    UPDATE users SET role = 'full' WHERE role = 'member';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS corp_id INTEGER;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS blocked BOOLEAN NOT NULL DEFAULT FALSE;

    CREATE TABLE IF NOT EXISTS maps (
      id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id        INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name           TEXT        NOT NULL DEFAULT 'New Map',
      corp_id        INTEGER,
      locked         BOOLEAN     NOT NULL DEFAULT FALSE,
      last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS corp_id        INTEGER;
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS locked         BOOLEAN     NOT NULL DEFAULT FALSE;
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    -- Alliance-scoped maps (a third scope above corp: personal -> corp ->
    -- alliance). alliance_id NOT NULL means the map is visible to the whole
    -- alliance (or every listed alliance when ALLIANCE_MAP_SHARED). Scope is
    -- exclusive: a corp map has corp_id, an alliance map has alliance_id.
    -- Managed only by alliance_admin. NULL for personal + corp maps.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS alliance_id    INTEGER;
    -- Read-only share links. Token is the only thing in the URL; the
    -- expiry column is the source of truth for "still valid" — a NULL
    -- token means sharing has been revoked outright.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS share_token      UUID;
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS share_expires_at TIMESTAMPTZ;
    -- Per-link inclusion flags. The owner picks these when they generate
    -- the link; live-PATCHable while a token is active. Defaults are
    -- FALSE so a freshly-created link starts with everything intel-free
    -- and the owner explicitly opts each category in.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS share_include_sigs       BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS share_include_bridges    BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS share_include_notes      BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS share_include_structures BOOLEAN NOT NULL DEFAULT FALSE;
    -- A share link made with "Never": valid until revoked (share_expires_at NULL).
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS share_no_expiry BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE maps ALTER COLUMN share_include_sigs    SET DEFAULT FALSE;
    ALTER TABLE maps ALTER COLUMN share_include_bridges SET DEFAULT FALSE;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_maps_share_token ON maps (share_token) WHERE share_token IS NOT NULL;

    -- Corp maps can opt in to being used as the *source* of a map merge.
    -- Default FALSE: a corp map stays private to its corp until a full/admin
    -- member explicitly enables it. Solo maps ignore this flag — their owner
    -- and share recipients can always merge from them.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS allow_as_merge_source BOOLEAN NOT NULL DEFAULT FALSE;
    -- Likewise, corp maps must opt in to being a merge *destination* before
    -- another map can be folded into them. Same full/admin gate; solo maps
    -- ignore it (owner / share recipients can always merge into them).
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS allow_as_merge_destination BOOLEAN NOT NULL DEFAULT FALSE;

    -- Per-map opt-out for Discord notifications. DEFAULT TRUE means every map —
    -- existing and future — notifies unless an admin explicitly excludes it
    -- (fail-open, so a new map never silently goes dark).
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS discord_notify BOOLEAN NOT NULL DEFAULT TRUE;

    -- Per-map opt-in for the lazy wormhole-removal sweep. When TRUE, a periodic
    -- server job (services/whSweep.ts) deletes WH sigs older than their type's
    -- max lifetime and quarantines (marks broken) any connection they backed.
    -- DEFAULT FALSE — purely opt-in, nothing auto-deletes until enabled.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS lazy_remove_wormholes BOOLEAN NOT NULL DEFAULT FALSE;
    -- The map's own layout for new systems, overriding each pilot's setting:
    -- '' = each pilot's choice (the default), 'clockwise' or 'flower', in
    -- placement_direction. auto_redraw (flower maps only) lays the chain out
    -- as a tree after each jump.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS placement_pattern TEXT NOT NULL DEFAULT '';
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS placement_direction TEXT NOT NULL DEFAULT 'east';
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS auto_redraw BOOLEAN NOT NULL DEFAULT FALSE;
    -- Map-level "Don't track K-space" policy for corp/alliance maps. When TRUE, no
    -- one on this map records K-space jumps, fully overriding each member's personal
    -- nexum.tracking.skipKspace while they are on the map. Only ever set on corp or
    -- alliance maps (personal maps keep the per-user setting). DEFAULT FALSE.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS skip_kspace BOOLEAN NOT NULL DEFAULT FALSE;
    -- Corp/alliance maps only: opt this map in to cross-map sync. Sigs and anoms
    -- scanned here are copied to the same system on the org's other maps that
    -- also have it on (alliance maps with alliance maps, corp maps with corp
    -- maps). Set by owner/admins. Personal maps use the per-user
    -- nexum.crossMapSync setting instead. DEFAULT FALSE.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS cross_map_sync BOOLEAN NOT NULL DEFAULT FALSE;
    -- Per-map grace period (hours) a connection stays past its expiry before the
    -- lifetime sweep collapses it (severs + drops its backing sigs) on lazy-removal
    -- maps. 0.5 = 30 min. Editable from the map settings; also applied to the sig
    -- sweep so a hole's sig and connection disappear together.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS collapse_grace_hours DOUBLE PRECISION NOT NULL DEFAULT 0.5;
    -- Gate links far from home expire (services/gateExpiry.ts): a link whose
    -- nearer end is this many hops or more from home, unused for this many
    -- hours. Both NULL (the default) = off.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS gate_expire_jumps INTEGER;
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS gate_expire_hours DOUBLE PRECISION;
    -- Signatures not seen (edited or re-pasted) for this many days are
    -- removed (services/sigAgeSweep.ts). NULL (the default) = off.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS sig_max_age_days INTEGER;

    -- Per-map bookmark-name format override. NULL (the default) means "no map
    -- policy" and each user falls back to their own nexum.sig.bookmarkFormat.
    -- When set, every user copying a bookmark on this map gets the same format,
    -- so shared bookmarks stay consistent across the group.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS bookmark_format TEXT;

    -- Per-map override for the relic/data/gas SITE bookmark format, mirroring
    -- bookmark_format above (which is wormhole-only). NULL = no map policy;
    -- users fall back to their own nexum.sig.siteBookmarkFormat.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS site_bookmark_format TEXT;

    -- Per-corp Discord notification settings (region filter). No row => the
    -- defaults below => notify for every region. The regions column holds
    -- region NAMES, matched directly against map_systems.region_name.
    CREATE TABLE IF NOT EXISTS corp_discord_settings (
      corp_id     INTEGER     PRIMARY KEY,
      all_regions BOOLEAN     NOT NULL DEFAULT TRUE,
      regions     TEXT[]      NOT NULL DEFAULT '{}',
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Per-event-type broadcast opt-outs, added alongside the region filter.
    -- DEFAULT TRUE keeps existing behaviour (chain saves broadcast) until an
    -- admin turns them off.
    ALTER TABLE corp_discord_settings ADD COLUMN IF NOT EXISTS notify_chains BOOLEAN NOT NULL DEFAULT TRUE;

    -- Connection-flag presets, so a corp can standardise its signals ("red
    -- skull always means DO NOT ROLL"). Mirrored corp/alliance pair for the
    -- same reason the Discord settings are: a map is corp- OR alliance-scoped,
    -- never both, so a read touches exactly one of these.
    --
    -- The list is JSONB rather than a row per preset: it is small, capped, and
    -- always read and written whole, and its order is part of the value.
    -- The org's starting UI configuration. An admin arranges their own layout
    -- and captures it; members inherit anything they have never set themselves.
    --
    -- One table with scope_kind/scope_id rather than the corp_* / alliance_*
    -- pair used by the Discord settings: that shape has to be ALTERed in
    -- lockstep every time it grows, and this one has no reason to repeat it.
    --
    -- Two payloads because the settings live in two places. The settings column
    -- mirrors users.ui_settings, which members inherit key-by-key whenever they
    -- have none of their own. The prefs column mirrors the dedicated columns on
    -- users, which are
    -- NOT NULL with schema defaults, so "never touched" is indistinguishable
    -- from "set to the same value" and those can only be applied when an
    -- account is created.
    CREATE TABLE IF NOT EXISTS org_ui_defaults (
      scope_kind TEXT        NOT NULL CHECK (scope_kind IN ('corp', 'alliance')),
      scope_id   INTEGER     NOT NULL,
      settings   JSONB       NOT NULL DEFAULT '{}'::jsonb,
      prefs      JSONB       NOT NULL DEFAULT '{}'::jsonb,
      updated_by INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (scope_kind, scope_id)
    );

    -- The org's colour theme (services/orgTheme.ts): four seed colours that
    -- members who haven't picked a theme of their own get. Its own table, not
    -- a column on org_ui_defaults, so capturing or clearing the default layout
    -- leaves it alone.
    CREATE TABLE IF NOT EXISTS org_themes (
      scope_kind TEXT        NOT NULL CHECK (scope_kind IN ('corp', 'alliance')),
      scope_id   INTEGER     NOT NULL,
      name       TEXT        NOT NULL DEFAULT '',
      seeds      JSONB       NOT NULL,
      updated_by INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (scope_kind, scope_id)
    );

    -- A map's own colour theme ({name, seeds}, the same shape as an org
    -- theme): everyone who opens the map sees it, so maps are easy to tell
    -- apart. Null = the pilot's own theme.
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS theme JSONB;

    CREATE TABLE IF NOT EXISTS corp_flag_presets (
      corp_id    INTEGER     PRIMARY KEY,
      presets    JSONB       NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS alliance_flag_presets (
      alliance_id INTEGER     PRIMARY KEY,
      presets     JSONB       NOT NULL DEFAULT '[]'::jsonb,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Alliance mirror of corp_discord_settings, so alliance maps get the same
    -- region filter + per-event-type toggles. A map is corp- OR alliance-scoped,
    -- never both, so its dispatch reads exactly one of these tables.
    CREATE TABLE IF NOT EXISTS alliance_discord_settings (
      alliance_id   INTEGER     PRIMARY KEY,
      all_regions   BOOLEAN     NOT NULL DEFAULT TRUE,
      regions       TEXT[]      NOT NULL DEFAULT '{}',
      notify_chains BOOLEAN     NOT NULL DEFAULT TRUE,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Wormhole filters for the new-connection notification: type code, dest
    -- class and hole size. Empty array = "all" (the default), otherwise the
    -- notification fires only when the hole matches. Applied to both scopes.
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS wh_types   TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS wh_classes TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS wh_sizes   TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS wh_types   TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS wh_classes TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS wh_sizes   TEXT[] NOT NULL DEFAULT '{}';

    -- Per-org, per-event-type webhook URLs (replaces the single DISCORD_WEBHOOK_URL
    -- env). NULL = that event type is off for the org. Connections = inbound K162
    -- + new-connection alerts; chains = saved-chain broadcasts. Seeded once from
    -- the old env value on boot (see seedDiscordWebhooksFromEnv), then env-free.
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS connections_webhook TEXT;
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS chains_webhook      TEXT;
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS connections_webhook TEXT;
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS chains_webhook      TEXT;

    -- Minimum solar-system security a revealed k-space exit must have for the
    -- new-connection notification to upgrade to the rich routing-intel embed.
    -- Default 0.45 (high-sec). Applied to both scopes.
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS exits_min_security REAL NOT NULL DEFAULT 0.45;
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS exits_min_security REAL NOT NULL DEFAULT 0.45;

    -- Kill alerts (zKill live feed): per-org webhook + a minimum ISK value the
    -- kill must clear to notify. NULL webhook = kill alerts off for the org;
    -- kill_min_isk default 0 = notify for every kill the feed already surfaces.
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS kill_webhook TEXT;
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS kill_webhook TEXT;
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS kill_min_isk BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS kill_min_isk BIGINT NOT NULL DEFAULT 0;

    CREATE TABLE IF NOT EXISTS map_systems (
      id            UUID        PRIMARY KEY,
      map_id        UUID        NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      eve_system_id INTEGER,
      name          TEXT        NOT NULL,
      system_class  TEXT        NOT NULL,
      effect        TEXT        NOT NULL DEFAULT 'none',
      statics       TEXT[]      NOT NULL DEFAULT '{}',
      region_name   TEXT,
      npc_type      TEXT,
      position_x    REAL        NOT NULL DEFAULT 0,
      position_y    REAL        NOT NULL DEFAULT 0,
      status        TEXT        NOT NULL DEFAULT 'unknown',
      is_home       BOOLEAN     NOT NULL DEFAULT FALSE,
      locked        BOOLEAN     NOT NULL DEFAULT FALSE,
      notes         TEXT        NOT NULL DEFAULT '',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS map_connections (
      id              UUID        PRIMARY KEY,
      map_id          UUID        NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      source_id       UUID        NOT NULL REFERENCES map_systems(id) ON DELETE CASCADE,
      target_id       UUID        NOT NULL REFERENCES map_systems(id) ON DELETE CASCADE,
      source_handle   TEXT,
      target_handle   TEXT,
      connection_type TEXT        NOT NULL DEFAULT 'standard',
      mass_status     TEXT,
      time_status     TEXT,
      size            TEXT        NOT NULL DEFAULT 'large',
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS wh_type   TEXT;
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS mass_used BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS eol_at    TIMESTAMPTZ;
    -- "Broken" = the backing wormhole sig was deleted (hole collapsed): the
    -- connection is kept on the map but quarantined (rendered severed, excluded
    -- from routing) so the chain is still traceable. See broken_chain_feature.
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS broken    BOOLEAN NOT NULL DEFAULT FALSE;
    -- Manual wormhole-lifetime override: when set, this is the estimated moment
    -- the hole collapses and it drives the connection's time bucket (fresh / <1d
    -- / <4h / <1h / expired). NULL = auto: the lifetime is derived on the fly
    -- from created_at + the wh_type's charted max life (see services/connLifetimeSweep.ts
    -- and the client's whLifetime util). Only user edits write this column, so a
    -- non-null value always wins over the auto estimate.
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS lifetime_expires_at TIMESTAMPTZ;
    -- Optional corp/alliance-shared "flag" on a connection: a single Phosphor
    -- icon export name (e.g. WarningIcon) + a free-text note, to mark intel like
    -- "DO NOT ROLL -- fleet inbound". Shown as a badge on the edge; the note
    -- surfaces on hover. Both NULL = no flag.
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS flag_icon TEXT;
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS flag_note TEXT;
    -- Opt-in: make the flag icon blink on the edge to grab attention.
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS flag_blink BOOLEAN NOT NULL DEFAULT FALSE;
    -- When a tracked pilot last crossed a link. Gate crossings aren't in the
    -- jump log (that's wormhole mass), so without this a gate link a fleet
    -- keeps flying still expired on its age.
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;
    -- A link end locked to its side of the system: layout tools leave it be.
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS source_handle_locked BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS target_handle_locked BOOLEAN NOT NULL DEFAULT FALSE;
    -- Sides (top/right/bottom/left) of a system locked by the user (Shift +
    -- double-click a side dot): every link on a locked side stays on it.
    ALTER TABLE map_systems     ADD COLUMN IF NOT EXISTS locked_sides TEXT[] NOT NULL DEFAULT '{}';
    -- Optional flag colour (hex, e.g. #f0a030). NULL = the default amber.
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS flag_color TEXT;
    ALTER TABLE map_systems     ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    -- Manual intel tag a user can apply to a system via right-click. Distinct
    -- from status (which is exploration state -- visited / cleared) -- this
    -- is who-is-home intel: friendly, hostile, occupied (neutral residents),
    -- empty. NULL means no tag.
    ALTER TABLE map_systems     ADD COLUMN IF NOT EXISTS intel TEXT;

    -- Per-system labels shown as pill badges above the node. labels holds the
    -- applied predefined ids (subset of a,b,c,1,2,3); custom_labels holds up to
    -- 3 user entries, each prefixed 't:<text>' or 'i:<IconName>'.
    ALTER TABLE map_systems     ADD COLUMN IF NOT EXISTS labels        TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE map_systems     ADD COLUMN IF NOT EXISTS custom_labels TEXT[] NOT NULL DEFAULT '{}';

    -- Single-character quick tag (A-Z / 0-9), shown as a prominent badge before
    -- the system name. A scalar like intel (not the labels array): one tag per
    -- system, NULL means untagged. Used for ad-hoc "system A / B / 1 / 2" marking.
    ALTER TABLE map_systems     ADD COLUMN IF NOT EXISTS tag           TEXT;

    -- Display-only per-system alias: a user-set label shown in place of the real
    -- system name on this map. NULL = show the real name. The real name still
    -- drives all logic (connections, leads-to, matching, ESI); this is cosmetic.
    ALTER TABLE map_systems     ADD COLUMN IF NOT EXISTS alias         TEXT;

    CREATE TABLE IF NOT EXISTS map_signatures (
      id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      system_id   UUID        NOT NULL REFERENCES map_systems(id) ON DELETE CASCADE,
      sig_id      TEXT        NOT NULL DEFAULT '',
      sig_type    TEXT        NOT NULL DEFAULT 'unknown',
      name        TEXT        NOT NULL DEFAULT '',
      notes       TEXT        NOT NULL DEFAULT '',
      wh_type     TEXT        NOT NULL DEFAULT '',
      wh_leads_to TEXT        NOT NULL DEFAULT '',
      ghost_type  TEXT        NOT NULL DEFAULT '',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS map_structures (
      id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      system_id      UUID        NOT NULL REFERENCES map_systems(id) ON DELETE CASCADE,
      name           TEXT        NOT NULL DEFAULT '',
      structure_type TEXT        NOT NULL DEFAULT 'unknown',
      owner_corp     TEXT        NOT NULL DEFAULT '',
      eve_id         BIGINT,
      notes          TEXT        NOT NULL DEFAULT '',
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Jump log: a passive, shared record of which known ships have physically
    -- jumped THROUGH a wormhole connection (either direction), so pilots can
    -- eyeball the mass that's gone through. Pure intel — it NEVER mutates the
    -- connection's mass_used (that's the rolling calculator's separate job).
    -- Each row is one crossing, recorded by the jumping pilot's own client.
    -- ship_* are resolved server-side from the SDE by type id (not client-trusted).
    CREATE TABLE IF NOT EXISTS map_connection_jumps (
      id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      connection_id  UUID        NOT NULL REFERENCES map_connections(id) ON DELETE CASCADE,
      map_id         UUID        NOT NULL,      -- for map-scoped reads / SSE routing
      direction      TEXT        NOT NULL DEFAULT 'forward',  -- source→target vs target→source
      from_eve_system_id INTEGER,               -- system jumped FROM (self-describing order)
      to_eve_system_id   INTEGER,               -- system jumped TO
      from_system_name   TEXT,                  -- resolved server-side from solar_systems
      to_system_name     TEXT,
      character_id   BIGINT,                    -- EVE character id of the pilot
      character_name TEXT,
      ship_type_id   INTEGER,
      ship_type_name TEXT,
      ship_group     TEXT,                       -- ship class, e.g. "Battleship"
      ship_mass      BIGINT,                     -- base SDE mass, kg
      hot            BOOLEAN     NOT NULL DEFAULT FALSE,  -- pilot had prop active (known by a viewer)
      jumped_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    -- Columns added after the table's first cut — CREATE TABLE IF NOT EXISTS won't
    -- add them to a DB that already has the table, so ALTER them in idempotently
    -- (no-op on a fresh DB where CREATE already made them).
    ALTER TABLE map_connection_jumps ADD COLUMN IF NOT EXISTS from_eve_system_id INTEGER;
    ALTER TABLE map_connection_jumps ADD COLUMN IF NOT EXISTS to_eve_system_id   INTEGER;
    ALTER TABLE map_connection_jumps ADD COLUMN IF NOT EXISTS from_system_name   TEXT;
    ALTER TABLE map_connection_jumps ADD COLUMN IF NOT EXISTS to_system_name     TEXT;
    ALTER TABLE map_connection_jumps ADD COLUMN IF NOT EXISTS hot BOOLEAN NOT NULL DEFAULT FALSE;

    -- Cosmic anomalies (no scanning required — already 100% on the probe
    -- scanner). Separate from map_signatures: anomalies have no wormhole
    -- type / leads-to, never back a connection, and aren't part of scan
    -- stats. Brand-new table, so created_by_user_id is included up front.
    CREATE TABLE IF NOT EXISTS map_anomalies (
      id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      system_id   UUID        NOT NULL REFERENCES map_systems(id) ON DELETE CASCADE,
      anom_id     TEXT        NOT NULL DEFAULT '',
      anom_type   TEXT        NOT NULL DEFAULT 'unknown',
      name        TEXT        NOT NULL DEFAULT '',
      notes       TEXT        NOT NULL DEFAULT '',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
    );

    -- Attribute sigs and structures to the user who created them, so the
    -- admin Users report can answer "last time X added a sig/struct on a
    -- corp map". Nullable: rows created before this migration stay NULL,
    -- and we deliberately ON DELETE SET NULL so dropping a user doesn't
    -- nuke the rows they touched.
    ALTER TABLE map_signatures ADD COLUMN IF NOT EXISTS created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE map_structures ADD COLUMN IF NOT EXISTS created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

    -- Signatures copied in by a map merge are flagged so they don't count as
    -- scanning activity. The reportable_signatures view is map_signatures minus
    -- those rows; user stats and admin reports read from the view, while the
    -- live signature pane still reads the real table (merged sigs show on the
    -- map, they just don't inflate anyone's numbers).
    ALTER TABLE map_signatures ADD COLUMN IF NOT EXISTS from_merge BOOLEAN NOT NULL DEFAULT FALSE;

    -- Provenance for rows written by the Thera/Turnur copy button, so the same
    -- button can later clear up after itself without touching anything a
    -- person made. NULL on every hand-created signature, which is what makes
    -- manual rows structurally unreachable by that cleanup.
    --
    -- scout_last_seen is the last time the feed still listed this hole. The
    -- cleanup needs "gone for a while", not "gone right now": eve-scout lists
    -- a hole until somebody reports it collapsed, so a single stale or partial
    -- read would otherwise delete live holes out of a chain.
    ALTER TABLE map_signatures  ADD COLUMN IF NOT EXISTS scout_connection_id TEXT;
    ALTER TABLE map_signatures  ADD COLUMN IF NOT EXISTS scout_last_seen     TIMESTAMPTZ;
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS scout_connection_id TEXT;
    CREATE INDEX IF NOT EXISTS idx_map_signatures_scout  ON map_signatures  (scout_connection_id) WHERE scout_connection_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_map_connections_scout ON map_connections (scout_connection_id) WHERE scout_connection_id IS NOT NULL;
    CREATE OR REPLACE VIEW reportable_signatures AS
      SELECT * FROM map_signatures WHERE from_merge = FALSE;

    -- Optional links from a connection to the wormhole signature backing each
    -- end: the sig you warp to in the source system, and the (usually K162) sig
    -- in the target. Lets saved chains show exact "warp to ABC-123" directions.
    -- ON DELETE SET NULL so deleting/quarantining a sig just unlinks the hop
    -- rather than dropping the connection. Added after map_signatures exists so
    -- the FK target is present; ADD COLUMN IF NOT EXISTS keeps it idempotent.
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS source_signature_id UUID REFERENCES map_signatures(id) ON DELETE SET NULL;
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS target_signature_id UUID REFERENCES map_signatures(id) ON DELETE SET NULL;

    -- Discord dedupe: a connection is broadcast at most once, the first time it
    -- becomes a confirmed wormhole link (standard + a backing sig). Set true on
    -- send so a later edit (mass/time/type change, or filling in the sig after a
    -- manual connect) can re-check without re-broadcasting. On first add, mark
    -- every EXISTING connection as already-handled so the current chain isn't
    -- re-announced when its holes are next edited after deploy — guarded so the
    -- backfill runs exactly once, not on every boot.
    -- discord_notified: broadcast at least once. discord_notified_known: the
    -- broadcast carried a KNOWN wormhole type (not a bare K162) — lets a hole
    -- first announced as an unknown K162 re-broadcast once when its real type is
    -- scanned. Each column is guarded and backfilled INDEPENDENTLY (TRUE for
    -- pre-existing connections, so the current chain isn't re-announced) — the
    -- second must not be gated on the first, since an earlier deploy may already
    -- have added discord_notified alone.
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'map_connections' AND column_name = 'discord_notified'
      ) THEN
        ALTER TABLE map_connections ADD COLUMN discord_notified BOOLEAN NOT NULL DEFAULT FALSE;
        UPDATE map_connections SET discord_notified = TRUE;
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'map_connections' AND column_name = 'discord_notified_known'
      ) THEN
        ALTER TABLE map_connections ADD COLUMN discord_notified_known BOOLEAN NOT NULL DEFAULT FALSE;
        UPDATE map_connections SET discord_notified_known = TRUE;
      END IF;
    END $$;

    -- Saved chains: a named, user-recorded path through the map's own
    -- connections (A..B). Stored as the explicit step sequence — ordered
    -- system ids + the connection traversed between each pair — so hops can be
    -- shown step-by-step and flagged broken when a connection goes away,
    -- without silently re-routing. The id arrays reference map_systems /
    -- map_connections by value (not FK arrays — Postgres has no per-element FK);
    -- the app validates each hop against the live map when rendering. Rows are
    -- map-scoped and cascade-deleted with the map.
    CREATE TABLE IF NOT EXISTS map_routes (
      id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      map_id             UUID        NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      name               TEXT        NOT NULL DEFAULT '',
      system_ids         UUID[]      NOT NULL DEFAULT '{}',
      connection_ids     UUID[]      NOT NULL DEFAULT '{}',
      created_by_user_id INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_map_routes_map ON map_routes (map_id);
    -- User-defined ordering for the chains list (drag-and-drop reorder).
    -- Existing rows default to 0 and fall back to created_at, preserving their
    -- current order until the user reorders.
    ALTER TABLE map_routes ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

    -- Tracks one-shot data migrations that must NOT re-run on every boot
    -- (unlike the idempotent DDL above) — e.g. a backfill we don't want to
    -- keep re-applying over later manual edits.
    CREATE TABLE IF NOT EXISTS applied_migrations (
      name       TEXT        PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- One-time: classify existing connections that are really in-game gates.
    -- A 'standard' (wormhole-default) connection whose two endpoints are
    -- stargate-adjacent in the SDE and which carries no wormhole type is a
    -- gate. Only 'standard' rows are touched — connections the user marked
    -- 'jumpgate' stay Ansiblex, and an explicit wormhole type is preserved.
    -- Guarded by applied_migrations so it runs once per version and never
    -- re-flips a manual correction. New connections are classified the same way
    -- at creation time. Bumped to v3 to re-sweep gates that a create-time race
    -- (connection classified before the just-jumped-to system row committed)
    -- left mis-tagged as 'standard'; the race itself is fixed by passing the
    -- endpoints' eve ids on the connection POST.
    DO $gateclassify$
    BEGIN
      IF to_regclass('public.map_stargates') IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM applied_migrations WHERE name = 'gate_classify_v3') THEN
        UPDATE map_connections c
           SET connection_type = 'gate'
          FROM map_systems s, map_systems t
         WHERE c.source_id = s.id AND c.target_id = t.id
           AND c.connection_type = 'standard'
           AND COALESCE(c.wh_type, '') = ''
           AND s.eve_system_id IS NOT NULL AND t.eve_system_id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM map_stargates g
              WHERE (g.system_id = s.eve_system_id AND g.destination_system_id = t.eve_system_id)
                 OR (g.system_id = t.eve_system_id AND g.destination_system_id = s.eve_system_id)
           );
        INSERT INTO applied_migrations(name) VALUES ('gate_classify_v3');
      END IF;
    END
    $gateclassify$;

    -- Resolved owner corp ID for structures. Populated by ESI lookup when
    -- the user supplies an eve_id (the structure's in-game ID) or when
    -- the structure name parser finds a known corp/alliance. Lets the
    -- structures pane apply standings-based tints per row.
    ALTER TABLE map_structures ADD COLUMN IF NOT EXISTS owner_corp_id INTEGER;

    -- Removed: known_structures was the cluster-wide cache of structures
    -- auto-discovered via corp ESI / a public dataset. The feature (and the
    -- Ansiblex routing derived from it) has been dropped; manual per-map
    -- structures live in map_structures and are unaffected.
    DROP TABLE IF EXISTS known_structures;

    -- EVE universe coordinates (metres) for each solar system, from the SDE
    -- mapSolarSystems position object. Used to lay out region maps Dotlan-style
    -- (project x/z onto the galactic plane; y is "up" and dropped). The table
    -- is created by the SDE seed (setup-db), so guard with IF EXISTS; columns
    -- are backfilled by setup-db / scripts/backfill-coords.ts.
    ALTER TABLE IF EXISTS solar_systems ADD COLUMN IF NOT EXISTS pos_x DOUBLE PRECISION;
    ALTER TABLE IF EXISTS solar_systems ADD COLUMN IF NOT EXISTS pos_y DOUBLE PRECISION;
    ALTER TABLE IF EXISTS solar_systems ADD COLUMN IF NOT EXISTS pos_z DOUBLE PRECISION;
    -- CCP's official 2D star-map projection (mapSolarSystems position2D). This
    -- is what region maps lay out from — connected systems sit adjacent the way
    -- the in-game map / Dotlan show them, unlike a raw x/z projection of the 3D
    -- position which drops the vertical axis.
    ALTER TABLE IF EXISTS solar_systems ADD COLUMN IF NOT EXISTS pos2d_x DOUBLE PRECISION;
    ALTER TABLE IF EXISTS solar_systems ADD COLUMN IF NOT EXISTS pos2d_y DOUBLE PRECISION;
    -- Static celestial metadata for the system-info panel, all SDE-derived so it
    -- never needs a live ESI call once seeded: sun_type is the star's item_types
    -- name (e.g. "Sun K3 (Yellow Small)"); the *_count columns are tallies from
    -- mapPlanets/Moons/AsteroidBelts/Stargates. Added here (IF EXISTS) so an
    -- already-running install gets the columns on boot; they stay NULL until the
    -- next setup-db re-seed fills them, and the panel falls back to live ESI for
    -- any system whose counts are still NULL.
    ALTER TABLE IF EXISTS solar_systems ADD COLUMN IF NOT EXISTS sun_type       TEXT;
    ALTER TABLE IF EXISTS solar_systems ADD COLUMN IF NOT EXISTS planet_count   INTEGER;
    ALTER TABLE IF EXISTS solar_systems ADD COLUMN IF NOT EXISTS moon_count     INTEGER;
    ALTER TABLE IF EXISTS solar_systems ADD COLUMN IF NOT EXISTS belt_count     INTEGER;
    ALTER TABLE IF EXISTS solar_systems ADD COLUMN IF NOT EXISTS stargate_count INTEGER;

    -- Anonymous deployment pings (NEXUM_TELEMETRY, on by default). One row per install,
    -- keyed by a random per-instance id; stores the app version, seen timestamps
    -- and two AGGREGATE counts (# maps, # users) for vague scale analytics —
    -- deliberately NO IP and no identifying user/map data. On most installs this
    -- stays empty; only the project's central collector receives pings.
    CREATE TABLE IF NOT EXISTS telemetry_pings (
      instance_id TEXT        PRIMARY KEY,
      version     TEXT,
      map_count   INTEGER,
      user_count  INTEGER,
      first_seen  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ping_count  INTEGER     NOT NULL DEFAULT 1
    );
    -- Backfill the aggregate-count columns onto an already-collecting instance.
    ALTER TABLE telemetry_pings ADD COLUMN IF NOT EXISTS map_count  INTEGER;
    ALTER TABLE telemetry_pings ADD COLUMN IF NOT EXISTS user_count INTEGER;

    CREATE TABLE IF NOT EXISTS user_events (
      id          BIGSERIAL   PRIMARY KEY,
      user_id     INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_type  TEXT        NOT NULL,
      sig_type    TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Track which map a user_event belongs to, so the admin Users report
    -- can scope counts to corp maps. Nullable for compatibility with rows
    -- created before this migration; no FK because we want events to
    -- survive even after the map is force-deleted.
    ALTER TABLE user_events ADD COLUMN IF NOT EXISTS map_id UUID;

    -- The signature a 'signature' event was logged for, so the scan stats can
    -- take its type once it's known: a sig pasted as unknown and typed later
    -- otherwise stayed 'unknown' in the stats for good. No FK, same as map_id:
    -- the event outlives the sig.
    ALTER TABLE user_events ADD COLUMN IF NOT EXISTS signature_id UUID;

    -- Cluster-wide log of K-space systems where a Covert Research Facility
    -- signature ("Ghost site") has been observed. One row per system, with
    -- observation count + first/last seen for spawn-rate analysis. Static
    -- columns (sun_type, planet/moon counts) are filled once via ESI on
    -- first detection — they never change.
    CREATE TABLE IF NOT EXISTS ghost_site_systems (
      eve_system_id      INTEGER     PRIMARY KEY,
      system_name        TEXT        NOT NULL,
      constellation_name TEXT,
      region_name        TEXT,
      system_class       TEXT        NOT NULL,
      sun_type           TEXT,
      planet_count       INTEGER,
      moon_count         INTEGER,
      observations       INTEGER     NOT NULL DEFAULT 1,
      first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS system_activity (
      eve_system_id INTEGER     NOT NULL,
      hour          TIMESTAMPTZ NOT NULL,
      jumps         INTEGER     NOT NULL DEFAULT 0,
      ship_kills    INTEGER     NOT NULL DEFAULT 0,
      pod_kills     INTEGER     NOT NULL DEFAULT 0,
      npc_kills     INTEGER     NOT NULL DEFAULT 0,
      PRIMARY KEY (eve_system_id, hour)
    );

    CREATE INDEX IF NOT EXISTS idx_maps_user             ON maps (user_id);
    CREATE INDEX IF NOT EXISTS idx_map_systems_map       ON map_systems (map_id);

    -- Enforce one node per (map, eve_system). Run a one-shot dedup of any
    -- pre-existing duplicates first — re-point connections / sigs /
    -- structures at the survivor (oldest row wins), then drop the losers.
    -- The dedup is a no-op once the constraint is in place.
    DO $migration$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM map_systems
        WHERE eve_system_id IS NOT NULL
        GROUP BY map_id, eve_system_id
        HAVING COUNT(*) > 1
      ) THEN
        CREATE TEMP TABLE _system_dups ON COMMIT DROP AS
        SELECT
          loser.id AS loser_id,
          winner.id AS winner_id
        FROM (
          SELECT id, map_id, eve_system_id,
                 ROW_NUMBER() OVER (PARTITION BY map_id, eve_system_id
                                    ORDER BY created_at, id) AS rn
          FROM map_systems WHERE eve_system_id IS NOT NULL
        ) loser
        JOIN (
          SELECT id, map_id, eve_system_id,
                 ROW_NUMBER() OVER (PARTITION BY map_id, eve_system_id
                                    ORDER BY created_at, id) AS rn
          FROM map_systems WHERE eve_system_id IS NOT NULL
        ) winner
          ON loser.map_id        = winner.map_id
         AND loser.eve_system_id = winner.eve_system_id
         AND winner.rn = 1
        WHERE loser.rn > 1;

        UPDATE map_connections SET source_id = d.winner_id
          FROM _system_dups d WHERE source_id = d.loser_id;
        UPDATE map_connections SET target_id = d.winner_id
          FROM _system_dups d WHERE target_id = d.loser_id;
        UPDATE map_signatures  SET system_id = d.winner_id
          FROM _system_dups d WHERE system_id = d.loser_id;
        UPDATE map_structures  SET system_id = d.winner_id
          FROM _system_dups d WHERE system_id = d.loser_id;

        -- A connection re-pointed onto itself is no longer a connection.
        DELETE FROM map_connections WHERE source_id = target_id;

        -- After re-pointing, two distinct connections may now point at the
        -- same (src,tgt) pair. Keep the oldest.
        DELETE FROM map_connections c
        WHERE EXISTS (
          SELECT 1 FROM map_connections c2
          WHERE c2.id <> c.id
            AND c2.map_id = c.map_id
            AND LEAST(c2.source_id, c2.target_id)    = LEAST(c.source_id, c.target_id)
            AND GREATEST(c2.source_id, c2.target_id) = GREATEST(c.source_id, c.target_id)
            AND c2.created_at < c.created_at
        );

        DELETE FROM map_systems WHERE id IN (SELECT loser_id FROM _system_dups);
      END IF;
    END
    $migration$;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_map_systems_eve_system
      ON map_systems (map_id, eve_system_id)
      WHERE eve_system_id IS NOT NULL;
    -- By EVE system alone, for lookups across every map: the kill feed's
    -- webhook check runs one per kill, and the cross-map sync per jump.
    -- (map_id, eve_system_id) can't serve a query without the map_id.
    CREATE INDEX IF NOT EXISTS idx_map_systems_eve_system
      ON map_systems (eve_system_id)
      WHERE eve_system_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_map_connections_map   ON map_connections (map_id);
    -- FK referencing columns on map_connections. Postgres does NOT auto-index a
    -- referencing side, so without these every map_signatures DELETE (the wh /
    -- lifetime sweeps run these on a timer) and every map_systems DELETE / map
    -- cascade seq-scans the whole map_connections table to find referencing rows.
    CREATE INDEX IF NOT EXISTS idx_map_connections_source     ON map_connections (source_id);
    CREATE INDEX IF NOT EXISTS idx_map_connections_target     ON map_connections (target_id);
    CREATE INDEX IF NOT EXISTS idx_map_connections_source_sig ON map_connections (source_signature_id);
    CREATE INDEX IF NOT EXISTS idx_map_connections_target_sig ON map_connections (target_signature_id);
    CREATE INDEX IF NOT EXISTS idx_map_signatures_system ON map_signatures (system_id);
    -- FK referencing column — Postgres doesn't auto-index it, and a connection
    -- delete cascades to these, so index it to avoid a seq-scan per connection drop.
    CREATE INDEX IF NOT EXISTS idx_conn_jumps_conn ON map_connection_jumps (connection_id, jumped_at DESC);
    CREATE INDEX IF NOT EXISTS idx_map_structures_system ON map_structures (system_id);
    CREATE INDEX IF NOT EXISTS idx_user_events_user      ON user_events (user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_system_activity       ON system_activity (eve_system_id, hour DESC);
    CREATE INDEX IF NOT EXISTS idx_system_activity_hour  ON system_activity (hour);
    CREATE INDEX IF NOT EXISTS idx_maps_last_active      ON maps (last_active_at) WHERE corp_id IS NOT NULL OR alliance_id IS NOT NULL;
    -- Per-creator attribution (stats dashboard + admin reports) and corp-scoped
    -- lookups (quota counts, corp map listing) hit these columns; without an
    -- index they sequential-scan the whole table.
    CREATE INDEX IF NOT EXISTS idx_map_signatures_creator ON map_signatures (created_by_user_id);
    CREATE INDEX IF NOT EXISTS idx_map_structures_creator ON map_structures (created_by_user_id);
    CREATE INDEX IF NOT EXISTS idx_map_anomalies_system  ON map_anomalies (system_id);
    CREATE INDEX IF NOT EXISTS idx_map_anomalies_creator ON map_anomalies (created_by_user_id);
    CREATE INDEX IF NOT EXISTS idx_user_events_map         ON user_events (map_id);
    CREATE INDEX IF NOT EXISTS idx_user_events_signature   ON user_events (signature_id) WHERE signature_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_maps_corp               ON maps (corp_id);
    CREATE INDEX IF NOT EXISTS idx_maps_alliance           ON maps (alliance_id);

    CREATE TABLE IF NOT EXISTS admin_audit (
      id                  BIGSERIAL   PRIMARY KEY,
      actor_user_id       INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      actor_character_id  BIGINT,
      target_user_id      INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      target_character_id BIGINT,
      action              TEXT        NOT NULL,
      old_value           TEXT,
      new_value           TEXT,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit (created_at DESC);

    -- Standings (player contacts). Three owner tables keyed by character /
    -- corp / alliance. Each row carries the standing (-10..+10) toward a
    -- specific (contact_kind, contact_id) target. Shared at corp/alliance
    -- level so one Contact-Manager pulling once benefits the whole corp.
    -- Personal character contacts stay per-character.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS alliance_id INTEGER;

    CREATE TABLE IF NOT EXISTS character_standings (
      character_id  INTEGER     NOT NULL,
      contact_kind  TEXT        NOT NULL,
      contact_id    INTEGER     NOT NULL,
      standing      REAL        NOT NULL,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (character_id, contact_kind, contact_id)
    );

    CREATE TABLE IF NOT EXISTS corp_standings (
      corp_id            INTEGER     NOT NULL,
      contact_kind       TEXT        NOT NULL,
      contact_id         INTEGER     NOT NULL,
      standing           REAL        NOT NULL,
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by_user_id INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY (corp_id, contact_kind, contact_id)
    );

    CREATE TABLE IF NOT EXISTS alliance_standings (
      alliance_id        INTEGER     NOT NULL,
      contact_kind       TEXT        NOT NULL,
      contact_id         INTEGER     NOT NULL,
      standing           REAL        NOT NULL,
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by_user_id INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY (alliance_id, contact_kind, contact_id)
    );

    -- Tracks when we last *successfully* fetched standings for a given
    -- owner so we can throttle refreshes (and so we know whether a 403
    -- means "no role" vs "first ever fetch").
    CREATE TABLE IF NOT EXISTS standings_refresh (
      owner_kind      TEXT        NOT NULL,
      owner_id        INTEGER     NOT NULL,
      last_fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (owner_kind, owner_id)
    );

    CREATE INDEX IF NOT EXISTS idx_char_standings_target     ON character_standings (contact_kind, contact_id);
    CREATE INDEX IF NOT EXISTS idx_corp_standings_target     ON corp_standings     (contact_kind, contact_id);
    CREATE INDEX IF NOT EXISTS idx_alliance_standings_target ON alliance_standings (contact_kind, contact_id);

    -- Cluster-wide name cache for EVE entities (characters, corps, alliances,
    -- and anything else ESI /universe/names/ returns). Populated lazily on
    -- demand by resolveEntityNames(); used to label killmails, standings,
    -- structure owners, etc. without paying the ESI cost every render.
    --
    -- Names are effectively immutable for chars/corps; alliances rename
    -- rarely. fetched_at lets callers apply a staleness policy if they care
    -- (most don't — a 30-day re-resolve is more than enough).
    CREATE TABLE IF NOT EXISTS entity_names (
      id          BIGINT      PRIMARY KEY,
      name        TEXT        NOT NULL,
      category    TEXT        NOT NULL,
      fetched_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Per-map grants of edit access to either an individual EVE character or
    -- an entire corp. Targets are stored as raw EVE IDs (not user_ids) so a
    -- share survives the recipient not having logged into Nexum yet — their
    -- first login resolves to a user row whose character_id matches.
    --
    -- Exactly one of target_character_id / target_corp_id is non-NULL; the
    -- CHECK enforces XOR. ON DELETE CASCADE on both map and granter so a
    -- deleted map / owner cleans up its grants automatically.
    CREATE TABLE IF NOT EXISTS map_shares (
      id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      map_id               UUID        NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      target_character_id  INTEGER,
      target_corp_id       INTEGER,
      granted_by_user_id   INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK ((target_character_id IS NOT NULL) <> (target_corp_id IS NOT NULL))
    );
    -- One grant per (map, target). Partial unique indexes are easier than a
    -- single composite that has to deal with NULLs.
    CREATE UNIQUE INDEX IF NOT EXISTS uq_map_shares_char ON map_shares (map_id, target_character_id) WHERE target_character_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_map_shares_corp ON map_shares (map_id, target_corp_id)      WHERE target_corp_id      IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_map_shares_char ON map_shares (target_character_id) WHERE target_character_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_map_shares_corp ON map_shares (target_corp_id)      WHERE target_corp_id      IS NOT NULL;

    -- Phase 2: alliance share targets (alliance installs only). Add the column,
    -- swap the 2-way XOR CHECK for an "exactly one of three" rule, and add the
    -- matching partial indexes. The original inline CHECK is unnamed (Postgres
    -- calls it map_shares_check); drop it by that name, then add a named one.
    ALTER TABLE map_shares ADD COLUMN IF NOT EXISTS target_alliance_id INTEGER;
    ALTER TABLE map_shares DROP CONSTRAINT IF EXISTS map_shares_check;
    ALTER TABLE map_shares DROP CONSTRAINT IF EXISTS map_shares_target_xor;
    ALTER TABLE map_shares ADD CONSTRAINT map_shares_target_xor CHECK (
      (target_character_id IS NOT NULL)::int
      + (target_corp_id     IS NOT NULL)::int
      + (target_alliance_id IS NOT NULL)::int = 1
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_map_shares_alliance ON map_shares (map_id, target_alliance_id) WHERE target_alliance_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_map_shares_alliance ON map_shares (target_alliance_id) WHERE target_alliance_id IS NOT NULL;

    -- Phase 3: per-grant permission, so an owner can share a map (incl. corp/
    -- alliance maps) view-only OR editable. TRUE = recipient can edit — the
    -- original share behaviour, so the default keeps every existing grant as
    -- edit; FALSE = read-only.
    ALTER TABLE map_shares ADD COLUMN IF NOT EXISTS can_write BOOLEAN NOT NULL DEFAULT TRUE;

    -- Last known solar system per user, updated from the ESI location poll as
    -- the pilot jumps. Lets the profile remember where they were last seen.
    -- INTEGER to match solar_systems.id (SDE-seeded); nullable until the first
    -- poll lands. No FK — system ids are immutable SDE data.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_known_system_id INTEGER;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_known_system_at TIMESTAMPTZ;

    -- "Pilots online" needs two things last_known_system_at can't give it.
    -- That column is written only when a pilot MOVES, so it means "last jumped",
    -- not "last seen" — someone docked for an hour reads as long gone. last_seen_at
    -- is touched on every location read instead (throttled to once a minute), so
    -- recency actually means recency. Ship is recorded on the same write: the
    -- location poll already fetches it, so this costs no extra ESI call.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at   TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS ship_type_id   INTEGER;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS ship_name      TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS ship_type_name TEXT;
    CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users (last_seen_at DESC) WHERE last_seen_at IS NOT NULL;

    -- True last-login timestamp, written only on an SSO auth (see auth callback).
    -- Distinct from updated_at, which is bumped by token refreshes, location
    -- tracking, the SDE/standings jobs, etc. — so it can't stand in for "last
    -- login". Seed it once from updated_at for pre-existing rows (a rough lower
    -- bound); real logins overwrite it from then on.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
    UPDATE users SET last_login_at = updated_at WHERE last_login_at IS NULL;
    -- Normalise the column to INTEGER for any DB that got the earlier BIGINT
    -- definition (BIGINT comes back from node-pg as a string, which breaks the
    -- numeric id comparison on the client). Guarded so it only rewrites once.
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'users' AND column_name = 'last_known_system_id' AND data_type = 'bigint'
      ) THEN
        ALTER TABLE users ALTER COLUMN last_known_system_id TYPE INTEGER;
      END IF;
    END $$;

    -- ── Multi-character (alt) support, phase 1 ───────────────────────────────
    -- An "owner" is one human; each users row (an EVE character) links to an
    -- owner. Personal maps will move to owner scope so a pilot's chain is
    -- visible across all their alts. Phase 1 only adds the columns + a 1:1
    -- backfill — nothing reads owner_id yet, so behaviour is unchanged.
    CREATE TABLE IF NOT EXISTS owners (
      id         SERIAL      PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS owner_id INTEGER REFERENCES owners(id) ON DELETE SET NULL;
    ALTER TABLE maps  ADD COLUMN IF NOT EXISTS owner_id INTEGER REFERENCES owners(id) ON DELETE SET NULL;

    -- One-time 1:1 backfill: an owner per existing character, then point each
    -- map at its character's owner. Idempotent — only touches NULL rows, so
    -- re-runs are no-ops and characters linked later keep their owner.
    DO $$
    DECLARE r RECORD; oid INTEGER;
    BEGIN
      FOR r IN SELECT id FROM users WHERE owner_id IS NULL LOOP
        INSERT INTO owners DEFAULT VALUES RETURNING id INTO oid;
        UPDATE users SET owner_id = oid WHERE id = r.id;
      END LOOP;
      UPDATE maps m SET owner_id = u.owner_id
        FROM users u WHERE m.user_id = u.id AND m.owner_id IS NULL;
    END $$;

    CREATE INDEX IF NOT EXISTS idx_users_owner ON users (owner_id);
    CREATE INDEX IF NOT EXISTS idx_maps_owner  ON maps  (owner_id);

    -- Opt-in: an account's characters share one set of settings (ui_settings
    -- and the preference columns), kept in step on every write. Off by default,
    -- so each character keeps its own until the account turns it on.
    ALTER TABLE owners ADD COLUMN IF NOT EXISTS share_settings BOOLEAN NOT NULL DEFAULT FALSE;
    -- When this character last changed a setting. updated_at can't stand in for
    -- it (token refreshes bump that); turning sharing on starts every character
    -- from the most recently changed one.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS settings_updated_at TIMESTAMPTZ;

    -- The ESI scopes this character's token was granted, read from the token at
    -- login and every refresh. NULL = not recorded yet (a token from before this
    -- column), treated as holding every scope. See utils/esiScopes.ts.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS esi_scopes TEXT[];

    -- Account-scoped API keys for the external read API. A key acts as one
    -- owner (account) with one bound character supplying role/corp context, so
    -- a key request resolves to exactly what that character sees in the app.
    -- We store a one-way sha-256 of the raw key (only ever compared, never
    -- decrypted — unlike the AES-GCM EVE tokens); the raw key is shown once at
    -- creation. See external_api_feature.md.
    CREATE TABLE IF NOT EXISTS api_tokens (
      id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id           INTEGER     NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      -- character whose role/corp this key acts with; NULL if that char is removed
      context_user_id    INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      token_hash         TEXT        NOT NULL UNIQUE,  -- sha-256 hex of the raw key
      token_prefix       TEXT        NOT NULL,         -- first chars, for display only
      name               TEXT        NOT NULL,         -- user label ("fleet bot")
      scope              TEXT        NOT NULL DEFAULT 'read',  -- 'read' | 'events'
      last_used_at       TIMESTAMPTZ,
      expires_at         TIMESTAMPTZ,                  -- NULL = no expiry
      created_by_user_id INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_api_tokens_owner ON api_tokens (owner_id);

    -- Login allow-list. Who may sign in to a restricted deployment, beyond the
    -- .env CORP_ID/ALLIANCE_ID core. Each row admits a corp, an alliance, or a
    -- single character by raw EVE id. Seeded from .env on boot (source='env',
    -- immutable from the admin API); everything else is managed live from the
    -- admin area. See access-control-design.md.
    CREATE TABLE IF NOT EXISTS access_grants (
      id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      kind          TEXT        NOT NULL CHECK (kind IN ('corp','alliance','character')),
      eve_id        BIGINT      NOT NULL,
      source        TEXT        NOT NULL DEFAULT 'admin' CHECK (source IN ('env','admin','share','standing')),
      note          TEXT,
      added_by_user INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (kind, eve_id)
    );
    CREATE INDEX IF NOT EXISTS idx_access_grants_lookup ON access_grants (kind, eve_id);

    -- Role to give an invited character the first time they log in. NULL keeps
    -- the deployment default (DEFAULT_USER_ROLE), which is what every grant made
    -- before this column did. Only meaningful for kind='character': a corp or
    -- alliance grant admits many people, and handing a whole corp a role on
    -- first login is not something an admin should be able to do in one click.
    -- Applied ONLY when the users row is created — see the role policy in
    -- routes/auth.ts — so a stale invite can never re-promote someone an admin
    -- has since demoted.
    ALTER TABLE access_grants ADD COLUMN IF NOT EXISTS role TEXT;
    -- The role vocabulary grows ('contributor' was added after this column
    -- shipped), so the constraint is replaced rather than created once —
    -- ADD COLUMN IF NOT EXISTS won't revisit a CHECK on a column that already
    -- exists, which would leave a deployed database rejecting the new role.
    ALTER TABLE access_grants DROP CONSTRAINT IF EXISTS access_grants_role_check;
    ALTER TABLE access_grants ADD CONSTRAINT access_grants_role_check
      CHECK (role IS NULL OR role IN ('alliance_admin','admin','full','edit','contributor','readonly'));

    -- Deployment-level key/value settings (distinct from per-user ui_settings).
    -- Phase 3 uses standings_login_enabled ('true'|'false') and
    -- standings_login_threshold ('5'|'10') for the standings auto-admit toggle.
    CREATE TABLE IF NOT EXISTS app_settings (
      key             TEXT        PRIMARY KEY,
      value           TEXT        NOT NULL,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by_user INTEGER     REFERENCES users(id) ON DELETE SET NULL
    );

    -- Saved jump-planner routes (account-scoped). Stores the inputs only; the
    -- route is recomputed on load against the account's current skills.
    CREATE TABLE IF NOT EXISTS jump_plans (
      id          UUID        PRIMARY KEY,
      owner_id    INTEGER     NOT NULL,
      name        TEXT        NOT NULL,
      from_eve_id INTEGER     NOT NULL,
      to_eve_id   INTEGER     NOT NULL,
      ship_class  TEXT        NOT NULL,
      objective   TEXT        NOT NULL DEFAULT 'hops',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_jump_plans_owner ON jump_plans (owner_id);
    -- Persist the routing controls with a saved plan (added after the table).
    ALTER TABLE jump_plans ADD COLUMN IF NOT EXISTS avoid_system_ids    INTEGER[] NOT NULL DEFAULT '{}';
    ALTER TABLE jump_plans ADD COLUMN IF NOT EXISTS waypoint_system_ids INTEGER[] NOT NULL DEFAULT '{}';
    ALTER TABLE jump_plans ADD COLUMN IF NOT EXISTS prefer_level        TEXT      NOT NULL DEFAULT 'off';

    -- Saved gate routes (account-scoped). Same shape and reasoning as
    -- jump_plans above -- inputs only, the route itself is recomputed on load so
    -- a saved plan reflects the chain as it stands today rather than a snapshot
    -- of whatever holes were open when it was saved. Named to pair with
    -- jump_plans (capital jumps) rather than overload "routes", which map_routes
    -- already uses for saved chains through a single map.
    CREATE TABLE IF NOT EXISTS route_plans (
      id          UUID        PRIMARY KEY,
      owner_id    INTEGER     NOT NULL,
      name        TEXT        NOT NULL,
      from_eve_id INTEGER     NOT NULL,
      to_eve_id   INTEGER     NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_route_plans_owner ON route_plans (owner_id);

    -- Corp structures pulled from ESI (esi-corporations.read_structures.v1),
    -- scoped by corporation. Populated by a role-holding member's refresh; any
    -- corp member can read them (e.g. as jump-planner endpoints). The full set
    -- for a corp is replaced on each sync, so stale structures drop out.
    CREATE TABLE IF NOT EXISTS structures (
      structure_id    BIGINT      PRIMARY KEY,
      corporation_id  INTEGER     NOT NULL,
      name            TEXT        NOT NULL DEFAULT '',
      solar_system_id INTEGER,
      type_id         INTEGER,
      type_name       TEXT        NOT NULL DEFAULT '',
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_structures_corp ON structures (corporation_id);

    -- NPC stations from the SDE (npcStations.jsonl), for jump-planner endpoints.
    -- Names aren't in the SDE (they're generated), so we store id/system/type and
    -- label them by system + station type at query time. Populated by setup-db's
    -- importNpcStations or scripts/backfill-npc-stations.ts.
    CREATE TABLE IF NOT EXISTS npc_stations (
      station_id      BIGINT  PRIMARY KEY,
      solar_system_id INTEGER,
      type_id         INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_npc_stations_system ON npc_stations (solar_system_id);
    -- Who runs the station and what it offers (SDE ownerID, and the service ids
    -- of its operation from stationOperations.jsonl), for the Closest Systems
    -- suggestions: a station with a clone bay, CONCORD's LP store. NULL until
    -- the importer fills them (setup-db tops up older deploys).
    ALTER TABLE npc_stations ADD COLUMN IF NOT EXISTS owner_id INTEGER;
    ALTER TABLE npc_stations ADD COLUMN IF NOT EXISTS services INTEGER[];

    -- NPC buyers of blue loot (Sleeper salvage), from ESI market orders: buy
    -- orders lasting 365 days are NPCs, a player's can't run past 90. Replaced
    -- whole on each refresh (services/blueLoot.ts), about weekly.
    CREATE TABLE IF NOT EXISTS blue_loot_buyers (
      station_id      BIGINT    PRIMARY KEY,
      solar_system_id INTEGER   NOT NULL,
      type_ids        INTEGER[] NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_blue_loot_buyers_system ON blue_loot_buyers (solar_system_id);
    CREATE TABLE IF NOT EXISTS blue_loot_refresh (
      id          BOOLEAN     PRIMARY KEY DEFAULT TRUE CHECK (id),
      finished_at TIMESTAMPTZ NOT NULL
    );

    -- ── ISK for extra maps (config.iskMaps, services/iskDonations.ts) ─────────
    -- The operator token that reads the donation corp's wallet journal.
    --
    -- In its OWN table, deliberately, not on the users row: login upserts
    -- refresh_token, so the reader character's next ordinary login would replace
    -- a wallet-scoped token with one that lacks the scope, and crediting would
    -- stop dead with nothing to show why.
    CREATE TABLE IF NOT EXISTS wallet_reader (
      character_id   INTEGER     PRIMARY KEY,
      character_name TEXT        NOT NULL DEFAULT '',
      refresh_token  TEXT        NOT NULL,
      scopes         TEXT        NOT NULL DEFAULT '',
      -- Donations count only from here on. ESI still returns 30 days of history,
      -- and connecting a reader must not retroactively hand out maps for it.
      credit_from    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_ok_at     TIMESTAMPTZ,
      last_error     TEXT,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- One row per journal entry seen. journal_id is ESI's own unique reference,
    -- so re-reading a page — which the hourly cache makes routine — can never
    -- credit the same donation twice.
    CREATE TABLE IF NOT EXISTS isk_donations (
      journal_id   BIGINT        PRIMARY KEY,
      character_id INTEGER       NOT NULL,
      -- NULL means the donating character isn't linked to any account. Held for
      -- an admin to assign rather than silently dropped.
      owner_id     INTEGER       REFERENCES owners(id) ON DELETE SET NULL,
      amount       NUMERIC(20,2) NOT NULL,
      reason       TEXT          NOT NULL DEFAULT '',
      occurred_at  TIMESTAMPTZ   NOT NULL,
      credited_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_isk_donations_owner ON isk_donations (owner_id);
    CREATE INDEX IF NOT EXISTS idx_isk_donations_unmatched
      ON isk_donations (occurred_at) WHERE owner_id IS NULL;

    -- Manual adjustment to an account's map allowance: admin goodwill, a refund,
    -- or crediting a donation that came from an unlinked character.
    ALTER TABLE owners ADD COLUMN IF NOT EXISTS map_bonus INTEGER NOT NULL DEFAULT 0;

    -- Ghost sites carry a tier (Lesser/Standard/Improved/Superior) that sets how
    -- hard the rats hit and which space the site belongs in. Read from the site
    -- name on a paste; stored here once a scout picks one by hand, so a
    -- mis-scanned or hand-typed name can be corrected without editing the name.
    ALTER TABLE map_signatures ADD COLUMN IF NOT EXISTS ghost_type TEXT NOT NULL DEFAULT '';

    -- K162 and k-space-exit pings are opt-in. Both default FALSE: an exit ping
    -- is new, and K162 previously fired for anyone with a connections webhook
    -- whether they wanted it or not. Existing orgs therefore lose K162 pings on
    -- upgrade until an admin switches them back on — a deliberate reset, since
    -- there was never a way to say no to them.
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS notify_k162  BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS notify_exits BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS notify_k162  BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS notify_exits BOOLEAN NOT NULL DEFAULT FALSE;

    -- More opt-in pings on the connections webhook: a hole marked end of life,
    -- and a hole into Thera or Turnur (announced whatever the wormhole filters
    -- say, since that's the point of asking for them).
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS notify_eol   BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS notify_thera BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS notify_eol   BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS notify_thera BOOLEAN NOT NULL DEFAULT FALSE;

    -- Special kills (a capital lost, 1B+ ISK, a dictor/HIC or smartbomb on the
    -- mail) get their own webhook, so they can go to a channel that pings, and
    -- ignore kill_min_isk. NULL = off. The kinds default to all four.
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS special_kill_webhook TEXT;
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS special_kill_webhook TEXT;
    ALTER TABLE corp_discord_settings     ADD COLUMN IF NOT EXISTS special_kill_kinds TEXT[] NOT NULL DEFAULT '{capital,billion,dictor,smartbomb}';
    ALTER TABLE alliance_discord_settings ADD COLUMN IF NOT EXISTS special_kill_kinds TEXT[] NOT NULL DEFAULT '{capital,billion,dictor,smartbomb}';

    -- When a connection was quarantined. The lazy-removal sweep greys a dead
    -- hole's line out first and deletes it once it has stayed broken this long,
    -- so a wrongly-severed link can still be restored in between.
    --
    -- Existing broken rows are stamped NOW() rather than back-dated, so the
    -- first sweep after an upgrade doesn't wipe every line a map has been
    -- carrying for weeks — they each get a full grace period instead.
    -- A hole's mass/life as observed at the signature, BEFORE it has been
    -- jumped and a connection exists to hold them. You can read both off a
    -- wormhole in space without going through it, so a scout can record them at
    -- scan time; these are staging only. Once a connection backs the sig the
    -- connection owns the state (one hole, two sigs, one connection — the
    -- connection is the single copy both sides read), and these are cleared.
    ALTER TABLE map_signatures ADD COLUMN IF NOT EXISTS mass_status TEXT NOT NULL DEFAULT '';
    ALTER TABLE map_signatures ADD COLUMN IF NOT EXISTS time_status TEXT NOT NULL DEFAULT '';
    -- The hole's size, seen on show-info before jumping it (xl/large/medium/
    -- small, '' unknown). Staging like mass/life: the connection's size takes
    -- over once a connection backs the sig.
    ALTER TABLE map_signatures ADD COLUMN IF NOT EXISTS wh_size TEXT NOT NULL DEFAULT '';
    -- A scout's correction to the site's scanning level ('1'-'5'); '' means
    -- use the level worked out from the site name.
    ALTER TABLE map_signatures ADD COLUMN IF NOT EXISTS scan_level TEXT NOT NULL DEFAULT '';

    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS broken_at TIMESTAMPTZ;
    UPDATE map_connections SET broken_at = NOW() WHERE broken = TRUE AND broken_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_map_connections_broken_at
      ON map_connections (broken_at) WHERE broken = TRUE;

    -- Thera/Turnur holes a scout has found already collapsed. eve-scout keeps
    -- listing them until someone reports it, and routing through a dead hole
    -- sends people on a wasted trip, so a flag here drops the connection from
    -- the route graph.
    --
    -- Scoped, never deployment-wide: on a corp/alliance install the flag is
    -- shared so one scout spares everyone the trip, otherwise it's the user's
    -- own. A stranger on a public instance can't affect anyone else's routing.
    -- The key is eve-scout's own signature id, which is unique per hole, so a
    -- new hole can never inherit a flag.
    CREATE TABLE IF NOT EXISTS scout_expired (
      connection_id TEXT        NOT NULL,
      scope_kind    TEXT        NOT NULL CHECK (scope_kind IN ('user', 'corp', 'alliance')),
      scope_id      INTEGER     NOT NULL,
      flagged_by    INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (connection_id, scope_kind, scope_id)
    );
    CREATE INDEX IF NOT EXISTS idx_scout_expired_scope
      ON scout_expired (scope_kind, scope_id);
    -- Prune key: rows outlive the hole they describe, and nothing reads one
    -- once it's gone from the feed.
    CREATE INDEX IF NOT EXISTS idx_scout_expired_created
      ON scout_expired (created_at);

    -- One person opting out of a map shared with their whole corp or alliance.
    --
    -- A map_shares row targets a character, a corp or an alliance, so an org
    -- grant is ONE row meaning "everyone in it". There is nothing individual
    -- to delete, and deleting the row would take the map from every member —
    -- so leaving one is recorded here instead of touching the grant.
    --
    -- Keyed on the OWNER, not the user: personal maps are owner-scoped, so a
    -- map left on your main stays left when you switch to an alt. Both sides
    -- cascade — the row is meaningless once either the map or the account is
    -- gone, and re-sharing a map is not supposed to resurrect an old opt-out.
    CREATE TABLE IF NOT EXISTS map_share_optouts (
      map_id     UUID        NOT NULL REFERENCES maps(id)   ON DELETE CASCADE,
      owner_id   INTEGER     NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (map_id, owner_id)
    );
    -- Read per map when the owner asks how many have opted out.
    CREATE INDEX IF NOT EXISTS idx_map_share_optouts_map
      ON map_share_optouts (map_id);

    -- One row per scan id per system. Without it two pilots pasting the same
    -- scan a moment apart (each browser only de-dupes against what it has
    -- loaded) both create the signature. Blank ids are exempt: "Add signature"
    -- makes an empty row to type into, and several can be open at once. Case is
    -- ignored so a hand-typed id can't sit beside the pasted one.
    --
    -- Existing duplicates are merged first: the oldest row survives, each of its
    -- empty fields is filled from the earliest duplicate that has a value,
    -- connections pointing at a duplicate are re-pointed, then the extras go.
    -- A no-op once the index exists.
    DO $migration$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'uq_map_signatures_system_sig') THEN
        CREATE TEMP TABLE _sig_dups ON COMMIT DROP AS
        SELECT id AS loser_id, winner_id FROM (
          SELECT id,
                 FIRST_VALUE(id) OVER w AS winner_id,
                 ROW_NUMBER()    OVER w AS rn
            FROM map_signatures
           WHERE sig_id <> ''
          WINDOW w AS (PARTITION BY system_id, UPPER(sig_id) ORDER BY created_at, id)
        ) ranked
        WHERE rn > 1;

        UPDATE map_signatures w SET
            sig_type    = CASE WHEN w.sig_type = 'unknown' THEN COALESCE((
                            SELECT l.sig_type FROM map_signatures l JOIN _sig_dups d ON d.loser_id = l.id
                             WHERE d.winner_id = w.id AND l.sig_type <> 'unknown'
                             ORDER BY l.created_at, l.id LIMIT 1), w.sig_type)
                          ELSE w.sig_type END,
            name        = CASE WHEN w.name = '' THEN COALESCE((
                            SELECT l.name FROM map_signatures l JOIN _sig_dups d ON d.loser_id = l.id
                             WHERE d.winner_id = w.id AND l.name <> ''
                             ORDER BY l.created_at, l.id LIMIT 1), w.name)
                          ELSE w.name END,
            notes       = CASE WHEN w.notes = '' THEN COALESCE((
                            SELECT l.notes FROM map_signatures l JOIN _sig_dups d ON d.loser_id = l.id
                             WHERE d.winner_id = w.id AND l.notes <> ''
                             ORDER BY l.created_at, l.id LIMIT 1), w.notes)
                          ELSE w.notes END,
            wh_type     = CASE WHEN w.wh_type = '' THEN COALESCE((
                            SELECT l.wh_type FROM map_signatures l JOIN _sig_dups d ON d.loser_id = l.id
                             WHERE d.winner_id = w.id AND l.wh_type <> ''
                             ORDER BY l.created_at, l.id LIMIT 1), w.wh_type)
                          ELSE w.wh_type END,
            wh_leads_to = CASE WHEN w.wh_leads_to = '' THEN COALESCE((
                            SELECT l.wh_leads_to FROM map_signatures l JOIN _sig_dups d ON d.loser_id = l.id
                             WHERE d.winner_id = w.id AND l.wh_leads_to <> ''
                             ORDER BY l.created_at, l.id LIMIT 1), w.wh_leads_to)
                          ELSE w.wh_leads_to END,
            ghost_type  = CASE WHEN w.ghost_type = '' THEN COALESCE((
                            SELECT l.ghost_type FROM map_signatures l JOIN _sig_dups d ON d.loser_id = l.id
                             WHERE d.winner_id = w.id AND l.ghost_type <> ''
                             ORDER BY l.created_at, l.id LIMIT 1), w.ghost_type)
                          ELSE w.ghost_type END,
            mass_status = CASE WHEN w.mass_status = '' THEN COALESCE((
                            SELECT l.mass_status FROM map_signatures l JOIN _sig_dups d ON d.loser_id = l.id
                             WHERE d.winner_id = w.id AND l.mass_status <> ''
                             ORDER BY l.created_at, l.id LIMIT 1), w.mass_status)
                          ELSE w.mass_status END,
            time_status = CASE WHEN w.time_status = '' THEN COALESCE((
                            SELECT l.time_status FROM map_signatures l JOIN _sig_dups d ON d.loser_id = l.id
                             WHERE d.winner_id = w.id AND l.time_status <> ''
                             ORDER BY l.created_at, l.id LIMIT 1), w.time_status)
                          ELSE w.time_status END,
            updated_at  = NOW()
         WHERE w.id IN (SELECT winner_id FROM _sig_dups);

        UPDATE map_connections SET source_signature_id = d.winner_id
          FROM _sig_dups d WHERE source_signature_id = d.loser_id;
        UPDATE map_connections SET target_signature_id = d.winner_id
          FROM _sig_dups d WHERE target_signature_id = d.loser_id;

        DELETE FROM map_signatures WHERE id IN (SELECT loser_id FROM _sig_dups);

        CREATE UNIQUE INDEX uq_map_signatures_system_sig
          ON map_signatures (system_id, UPPER(sig_id)) WHERE sig_id <> '';
      END IF;
    END
    $migration$;

    -- D-scan / local-scan analyser results. Public by unguessable id, kept a day
    -- (services/dscan.ts sweeps expired rows hourly). A logged-in pilot can pin
    -- one to a system on a map; the pin is by EVE system id so it survives the
    -- system being removed and re-added, and is dropped (not the scan) if the
    -- map goes.
    CREATE TABLE IF NOT EXISTS dscans (
      id            TEXT        PRIMARY KEY,
      kind          TEXT        NOT NULL,
      data          JSONB       NOT NULL,
      summary       JSONB       NOT NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at    TIMESTAMPTZ NOT NULL,
      created_by    INTEGER,
      map_id        UUID        REFERENCES maps(id) ON DELETE SET NULL,
      eve_system_id INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_dscans_expires ON dscans (expires_at);
    CREATE INDEX IF NOT EXISTS idx_dscans_map_system
      ON dscans (map_id, eve_system_id, created_at DESC) WHERE map_id IS NOT NULL;

    -- Player kills per system per UTC hour, from the live kill feed, kept 90
    -- days (services/pvpHistory.ts) for the system panel's PvP forecast.
    CREATE TABLE IF NOT EXISTS system_pvp_hours (
      eve_system_id INTEGER     NOT NULL,
      hour          TIMESTAMPTZ NOT NULL,
      kills         INTEGER     NOT NULL,
      PRIMARY KEY (eve_system_id, hour)
    );
    CREATE INDEX IF NOT EXISTS idx_system_pvp_hours_hour ON system_pvp_hours (hour);

    -- The last week of kills from the live feed (services/killStore.ts), for
    -- the killboard's whole-map view and its 1h / 24h / 7d windows.
    CREATE TABLE IF NOT EXISTS recent_kills (
      killmail_id           BIGINT           PRIMARY KEY,
      eve_system_id         INTEGER          NOT NULL,
      killed_at             TIMESTAMPTZ      NOT NULL,
      ship_type_id          INTEGER          NOT NULL DEFAULT 0,
      total_value           DOUBLE PRECISION NOT NULL DEFAULT 0,
      victim_character_id   INTEGER,
      victim_corporation_id INTEGER,
      victim_alliance_id    INTEGER,
      fb_character_id       INTEGER,
      fb_corporation_id     INTEGER,
      fb_alliance_id        INTEGER,
      fb_ship_type_id       INTEGER          NOT NULL DEFAULT 0,
      attacker_count        INTEGER          NOT NULL DEFAULT 0,
      solo                  BOOLEAN          NOT NULL DEFAULT FALSE,
      npc                   BOOLEAN          NOT NULL DEFAULT FALSE,
      tags                  TEXT[]           NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_recent_kills_system_time ON recent_kills (eve_system_id, killed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_recent_kills_time ON recent_kills (killed_at);

    -- Per-map audit log (services/mapAudit.ts): who changed what on a map, kept
    -- 30 days. The actor's character and the subject are stored as text at the
    -- time, so an entry still reads correctly after the character leaves or the
    -- system/connection is deleted. Goes with the map.
    CREATE TABLE IF NOT EXISTS map_audit (
      id             BIGSERIAL   PRIMARY KEY,
      map_id         UUID        NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      user_id        INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      character_id   BIGINT,
      character_name TEXT,
      via_api        BOOLEAN     NOT NULL DEFAULT FALSE,
      action         TEXT        NOT NULL,
      target_id      TEXT,
      subject        TEXT,
      details        JSONB,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_map_audit_map_time ON map_audit (map_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_map_audit_time ON map_audit (created_at);

    -- Recently deleted systems and connections, so undo can put back what the
    -- delete took with it (signatures, anomalies, structures, connections and
    -- their jump logs), not just the box. services/mapTrash.ts; kept an hour.
    CREATE TABLE IF NOT EXISTS map_trash (
      id          BIGSERIAL   PRIMARY KEY,
      map_id      UUID        NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      kind        TEXT        NOT NULL,          -- 'system' | 'connection'
      target_id   UUID        NOT NULL,          -- the deleted system / connection id
      deleted_by  INTEGER     REFERENCES users(id) ON DELETE CASCADE,
      payload     JSONB       NOT NULL,
      deleted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_map_trash_target ON map_trash (map_id, kind, target_id);
    CREATE INDEX IF NOT EXISTS idx_map_trash_time ON map_trash (deleted_at);

    -- Chain numbers ("L+1", services/chainNumber.ts): off unless a map turns
    -- them on. A system's number is its path from home (5162 = hole 5, then 1,
    -- then 6, then 2), handed out on the first jump into it: the lowest number
    -- nothing on the map holds, so one frees up once its system is gone. The
    -- row per parent number in map_chain_counters is the lock that keeps two
    -- pilots numbering at once apart (last_index is no longer used).
    ALTER TABLE maps ADD COLUMN IF NOT EXISTS chain_numbering BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE map_systems ADD COLUMN IF NOT EXISTS chain_label TEXT;
    -- Keep: any editor's "leave this alone" for the cleanup actions (Remove
    -- orphans / stranded). Lighter than locked: it can still be moved and removed.
    ALTER TABLE map_systems ADD COLUMN IF NOT EXISTS keep BOOLEAN NOT NULL DEFAULT FALSE;

    -- Usage counts for the anonymous ping (services/telemetry.ts): when a pilot
    -- last opened Nexum, last did so in the desktop app, and in which language.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at  TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_desktop_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS ui_lang         TEXT;
    -- The collector's daily history: one row per install per day, so monthly
    -- active users can be summed across installs (telemetry_pings only keeps
    -- each install's latest).
    CREATE TABLE IF NOT EXISTS telemetry_daily (
      instance_id TEXT  NOT NULL,
      day         DATE  NOT NULL DEFAULT CURRENT_DATE,
      version     TEXT,
      stats       JSONB NOT NULL DEFAULT '{}'::jsonb,
      PRIMARY KEY (instance_id, day)
    );
    -- The usage report reads by day across every install (the key leads with
    -- the install).
    CREATE INDEX IF NOT EXISTS idx_telemetry_daily_day ON telemetry_daily (day);
    -- The public usage page's link (#/usage/<token>); only a hash is kept.
    CREATE TABLE IF NOT EXISTS usage_share (
      id          BOOLEAN     PRIMARY KEY DEFAULT TRUE CHECK (id),
      token_hash  TEXT        NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS map_chain_counters (
      map_id     UUID    NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      parent     TEXT    NOT NULL,
      last_index INTEGER NOT NULL,
      PRIMARY KEY (map_id, parent)
    );

    -- A chain number reserved on a wormhole signature before anyone jumps it
    -- (services/chainNumber.ts): the system it leads to takes this number when
    -- it is jumped. Held like a system's number until it is taken or cleared.
    -- Live for 48 hours; the full label, not just the index.
    ALTER TABLE map_signatures ADD COLUMN IF NOT EXISTS chain_label       TEXT;
    ALTER TABLE map_signatures ADD COLUMN IF NOT EXISTS chain_reserved_at TIMESTAMPTZ;

    -- Map background pictures an admin offers their corp or alliance
    -- (services/orgBackgrounds.ts): up to five per org, one of them the
    -- default members see. Corp and alliance installs only. The picture is
    -- scaled down by the admin's browser before upload, and kept small.
    CREATE TABLE IF NOT EXISTS org_backgrounds (
      id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      scope_kind TEXT        NOT NULL CHECK (scope_kind IN ('corp', 'alliance')),
      scope_id   INTEGER     NOT NULL,
      name       TEXT        NOT NULL DEFAULT '',
      mime       TEXT        NOT NULL,
      data       BYTEA       NOT NULL,
      is_default BOOLEAN     NOT NULL DEFAULT FALSE,
      created_by INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_org_backgrounds_scope ON org_backgrounds (scope_kind, scope_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_org_backgrounds_default
      ON org_backgrounds (scope_kind, scope_id) WHERE is_default;

    -- Where a pilot has been seen (services/pilotSightings.ts): one row per
    -- pilot per local paste pinned to a system, or per watched pilot named in
    -- an intel line. Shared with everyone who can see the map, kept 30 days.
    CREATE TABLE IF NOT EXISTS pilot_sightings (
      id             BIGSERIAL   PRIMARY KEY,
      map_id         UUID        NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      eve_system_id  INTEGER     NOT NULL,
      character_id   INTEGER     NOT NULL,
      character_name TEXT        NOT NULL,
      corp_id        INTEGER,
      alliance_id    INTEGER,
      source         TEXT        NOT NULL CHECK (source IN ('local', 'intel')),
      seen_by        INTEGER     REFERENCES users(id) ON DELETE SET NULL,
      seen_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pilot_sightings_char ON pilot_sightings (character_id, seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pilot_sightings_seen ON pilot_sightings (seen_at);

    -- The shared roll plan on a hole (services/rollPlan.ts): the fleet rolling
    -- it, the passes flown and the states the hole showed, so everyone rolling
    -- sees one plan. NULL when nobody is rolling it.
    ALTER TABLE map_connections ADD COLUMN IF NOT EXISTS roll_plan JSONB;

    -- Ship and module names in EVE's other client languages ({"de": ...}), so a
    -- fit pasted from a German or Russian client is understood. item_types is
    -- the SDE seed's table, so IF EXISTS; filled on the next SDE import.
    ALTER TABLE IF EXISTS item_types ADD COLUMN IF NOT EXISTS names JSONB;

    -- ── Corp adverts (config.ads, services/corpAds.ts) ─────────────────────────
    -- A corp pays from its corp wallet to the ISK-for-maps corp; the same wallet
    -- reader sees the transfer. One row per journal entry, keyed on ESI's own
    -- unique id, so re-reading a cached page can never pay twice. How long an
    -- advert runs is worked out from these rows, never stored.
    CREATE TABLE IF NOT EXISTS corp_ad_payments (
      journal_id  BIGINT        PRIMARY KEY,
      corp_id     INTEGER       NOT NULL,
      amount      NUMERIC(20,2) NOT NULL,
      reason      TEXT          NOT NULL DEFAULT '',
      occurred_at TIMESTAMPTZ   NOT NULL,
      credited_at TIMESTAMPTZ   NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_corp_ad_payments_corp ON corp_ad_payments (corp_id);

    -- One row per advertising corp. The tagline shows only once an admin has
    -- approved it: a member's suggestion waits in tagline_pending until then.
    -- bonus_days is the admin's lever for goodwill or refunds; suspended takes
    -- an advert off the banner without touching what was paid.
    CREATE TABLE IF NOT EXISTS corp_ads (
      corp_id            INTEGER     PRIMARY KEY,
      name               TEXT        NOT NULL DEFAULT '',
      ticker             TEXT        NOT NULL DEFAULT '',
      tagline            TEXT        NOT NULL DEFAULT '',
      tagline_pending    TEXT,
      tagline_pending_by INTEGER,
      tagline_pending_at TIMESTAMPTZ,
      bonus_days         INTEGER     NOT NULL DEFAULT 0,
      suspended          BOOLEAN     NOT NULL DEFAULT FALSE,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    -- A corp applies before it pays: its tagline and website wait in the
    -- *_pending columns until an admin approves them. The website is where a
    -- click on the advert goes (EveWho when there is none).
    ALTER TABLE corp_ads ADD COLUMN IF NOT EXISTS website TEXT NOT NULL DEFAULT '';
    ALTER TABLE corp_ads ADD COLUMN IF NOT EXISTS website_pending TEXT;

    -- Hiding the adverts: an account chooses what its pilots' ISK donations
    -- buy (owners.donate_for: 'maps' or 'adfree'), and each donation keeps
    -- what it was for when it arrived (isk_donations.purpose), so switching
    -- back later never moves ISK already given. Only 'maps' donations count
    -- towards the map allowance.
    ALTER TABLE owners ADD COLUMN IF NOT EXISTS donate_for TEXT NOT NULL DEFAULT 'maps';
    ALTER TABLE isk_donations ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'maps';

    -- Chain numbers cleared by hand (services/chainNumber.ts clearChainNumbers),
    -- kept so they can be put back: the last clear, or everything cleared.
    -- One batch per clear. kind 'system' is a system's number, 'sig' a
    -- signature's. No foreign key on target_id: a removed system can come
    -- back from the bin with the same id. Rows go once restored, or after
    -- 30 days.
    CREATE TABLE IF NOT EXISTS map_chain_cleared (
      map_id      UUID        NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      batch       UUID        NOT NULL,
      kind        TEXT        NOT NULL CHECK (kind IN ('system', 'sig')),
      target_id   UUID        NOT NULL,
      label       TEXT        NOT NULL,
      reserved_at TIMESTAMPTZ,
      cleared_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_map_chain_cleared ON map_chain_cleared (map_id, cleared_at);

    -- Map notes and drawings (routes/mapNotes.ts): sticky notes, shaded
    -- areas and arrows on the map, shared with everyone on it. x/y is the
    -- top-left in map coordinates; w/h the size, or for an arrow the offset
    -- from its tail to its head (so it can be negative).
    CREATE TABLE IF NOT EXISTS map_notes (
      id          UUID        PRIMARY KEY,
      map_id      UUID        NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      kind        TEXT        NOT NULL CHECK (kind IN ('note', 'area', 'arrow')),
      x           DOUBLE PRECISION NOT NULL,
      y           DOUBLE PRECISION NOT NULL,
      w           DOUBLE PRECISION NOT NULL,
      h           DOUBLE PRECISION NOT NULL,
      text        TEXT        NOT NULL DEFAULT '',
      color       TEXT        NOT NULL DEFAULT 'yellow',
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by  TEXT,
      updated_by  TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_map_notes_map ON map_notes (map_id);

    -- History replay (services/mapReplay.ts): the map's systems, places and
    -- links, gzipped, saved after it changes (at most once a minute, only
    -- when something differs). Kept 30 days, plus the last one before that
    -- so the replay has a start. Goes with the map.
    CREATE TABLE IF NOT EXISTS map_replay (
      id          BIGSERIAL   PRIMARY KEY,
      map_id      UUID        NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      taken_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      hash        TEXT        NOT NULL,
      systems     INTEGER     NOT NULL,
      connections INTEGER     NOT NULL,
      data        BYTEA       NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_map_replay_map_time ON map_replay (map_id, taken_at);
  `);

  await encryptLegacyTokens();
  await syncSystemFactsFromSde();
}
