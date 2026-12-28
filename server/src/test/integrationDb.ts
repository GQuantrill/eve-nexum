// Shared harness for the DB-integration suites: connects to the throwaway `*_test`
// database (redirected by vitest.setup.ts), builds the real schema via migrate(),
// and provides truncate + seed helpers. Runs the REAL SQL — nothing here is
// mocked — so it catches authz bugs that the mocked-db unit tests cannot.
//
// Where the database comes from: CI provides one, and locally the run starts its
// own throwaway Postgres in Docker when none is reachable (src/test/globalSetup.ts).
// Only with NEXUM_TEST_DB=skip is there none, and then ensureIntegrationDb()
// returns false and the suites skip (describe.skipIf) rather than fail.
import { db } from '../db.js';
import { migrate } from '../migrate.js';

// connect-pg-simple creates its session table lazily on first login; migrate()
// doesn't. revalidateActiveSessions() reads sessions.sess->>'userId' + .expire,
// so build a matching table for the tests.
const SESSIONS_DDL = `
  CREATE TABLE IF NOT EXISTS sessions (
    sid    varchar     NOT NULL PRIMARY KEY,
    sess   json        NOT NULL,
    expire timestamp(6) NOT NULL
  );`;

// solar_systems / map_regions come from the SDE importer (setup-db), not from
// migrate(), so a test database has neither — and any route that joins them
// (account-locations, pilots-online, the region reads) 500s with "relation does
// not exist". Created here with the same shape setup-db uses, left EMPTY: suites
// that need a system seed one, and everything else behaves exactly as before
// against a table with no rows.
//
// The column list matters. A narrower stub is worse than nothing: migrate()'s
// SDE sync sees the table exist and then fails on the columns it's missing,
// which breaks every suite rather than one.
const SDE_DDL = `
  CREATE TABLE IF NOT EXISTS map_regions (
    id       INTEGER PRIMARY KEY,
    name     TEXT,
    npc_type TEXT
  );
  CREATE TABLE IF NOT EXISTS solar_systems (
    id               INTEGER      PRIMARY KEY,
    name             TEXT         NOT NULL,
    security         NUMERIC(6,4) NOT NULL DEFAULT 0,
    class            TEXT,
    effect           TEXT,
    statics          TEXT[]       NOT NULL DEFAULT '{}',
    constellation_id INTEGER,
    region_id        INTEGER,
    shattered        BOOLEAN      NOT NULL DEFAULT FALSE,
    pos_x            DOUBLE PRECISION,
    pos_y            DOUBLE PRECISION,
    pos_z            DOUBLE PRECISION,
    pos2d_x          DOUBLE PRECISION,
    pos2d_y          DOUBLE PRECISION
  );
  CREATE TABLE IF NOT EXISTS item_categories (
    id        INTEGER PRIMARY KEY,
    name      TEXT    NOT NULL,
    published BOOLEAN NOT NULL DEFAULT false
  );
  CREATE TABLE IF NOT EXISTS item_groups (
    id          INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL,
    category_id INTEGER NOT NULL,
    published   BOOLEAN NOT NULL DEFAULT false
  );
  CREATE TABLE IF NOT EXISTS item_types (
    id          INTEGER  PRIMARY KEY,
    name        TEXT     NOT NULL,
    group_id    INTEGER  NOT NULL,
    mass        NUMERIC,
    volume      NUMERIC,
    description TEXT,
    published   BOOLEAN  NOT NULL DEFAULT false,
    names       JSONB
  );
  CREATE TABLE IF NOT EXISTS item_dogma_attributes (
    type_id      INTEGER NOT NULL,
    attribute_id INTEGER NOT NULL,
    value        NUMERIC NOT NULL,
    PRIMARY KEY (type_id, attribute_id)
  );`;

let ready: Promise<boolean> | null = null;

export function ensureIntegrationDb(): Promise<boolean> {
  if (!ready) {
    ready = (async () => {
      try {
        await db.query('SELECT 1');
      } catch {
        return false; // no test DB reachable — suites skip
      }
      await migrate();
      await db.query(SESSIONS_DDL);
      await db.query(SDE_DDL);
      return true;
    })();
  }
  return ready;
}

const TABLES = [
  'solar_systems', 'map_regions', 'item_categories', 'item_groups', 'item_types', 'item_dogma_attributes', 'dscans', 'system_pvp_hours', 'recent_kills', 'system_activity',
  'access_grants', 'app_settings', 'map_shares', 'maps',
  'corp_standings', 'alliance_standings', 'character_standings',
  'standings_refresh', 'entity_names', 'sessions', 'user_events', 'users',
  // Account- and org-scoped config. None of these has an FK to users/owners, so
  // the CASCADE below does not reach them and rows would leak between cases.
  'route_plans',
  'corp_flag_presets', 'alliance_flag_presets', 'org_ui_defaults', 'org_themes',
  // ISK-for-maps. `owners` last: users.owner_id and maps.owner_id reference it,
  // and TRUNCATE ... CASCADE needs it in the same statement to clear cleanly.
  'corp_ad_payments', 'corp_ads',
  'isk_donations', 'wallet_reader', 'owners',
];

// Postgres's deadlock_detected. Transient by definition: one side is rolled
// back and a retry succeeds.
const DEADLOCK = '40P01';

export async function truncateAll(): Promise<void> {
  // TRUNCATE grabs ACCESS EXCLUSIVE on every table at once. Some request
  // handlers fire writes WITHOUT awaiting them -- character.ts updates
  // last_known_system_id that way on purpose, to keep the location poll fast --
  // so one can still be in flight on another pooled connection when the next
  // test truncates. The two then take locks in different orders and deadlock.
  //
  // Postgres only notices after deadlock_timeout, 1s by default, which is why
  // this failed at ~1015ms every time it failed. It reproduced about once in
  // four full-suite runs and never in isolation, which is what made it look
  // like a mystery rather than a lock-order problem.
  //
  // Retrying here rather than awaiting those writes in the handlers: they are
  // unawaited deliberately, and slowing a production poll to tidy up a test
  // would be the wrong trade.
  for (let attempt = 0; ; attempt++) {
    try {
      await db.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
      return;
    } catch (err) {
      if ((err as { code?: string }).code !== DEADLOCK || attempt >= 4) throw err;
      // Brief, growing pause so the in-flight write can finish and release.
      await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
    }
  }
}

export interface SeedUser {
  characterId: number;
  corpId?:     number | null;
  allianceId?: number | null;
  role?:       string;
  blocked?:    boolean;
  name?:       string;
}

// Insert a user row (most columns default) and return its generated id.
export async function seedUser(u: SeedUser): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO users (character_id, character_name, role, corp_id, alliance_id, blocked)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [u.characterId, u.name ?? `Pilot ${u.characterId}`, u.role ?? 'readonly',
     u.corpId ?? null, u.allianceId ?? null, u.blocked ?? false],
  );
  return rows[0].id;
}

let sidCounter = 0;

// Insert a session row for a user. Live by default; { expired: true } sets an
// expiry in the past so the revalidation scan (WHERE expire > NOW()) skips it.
export async function seedSession(userId: number, opts: { expired?: boolean } = {}): Promise<string> {
  const sid = `test-sid-${userId}-${++sidCounter}`;
  const expireExpr = opts.expired ? `NOW() - INTERVAL '1 hour'` : `NOW() + INTERVAL '1 day'`;
  await db.query(
    `INSERT INTO sessions (sid, sess, expire) VALUES ($1, $2::json, ${expireExpr})`,
    [sid, JSON.stringify({ userId })],
  );
  return sid;
}

export async function liveSessionCount(userId: number): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    `SELECT COUNT(*)::int AS n FROM sessions WHERE (sess->>'userId')::int = $1`,
    [userId],
  );
  return Number(rows[0]?.n ?? 0);
}
