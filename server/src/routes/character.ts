import { Router, type Response } from 'express';
import { config } from '../config.js';
import { esiFetch } from '../utils/esi.js';
import { db } from '../db.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { getValidToken, isScopeMissing } from '../utils/eveToken.js';
import { SCOPE } from '../utils/esiScopes.js';
import { createLogger } from '../utils/logger.js';
import { TtlCache } from '../utils/cache.js';
import { resolveEntityNames } from '../services/entityNames.js';
import { resolveOwnerId } from '../utils/owner.js';
import { withBearing } from '../services/kspaceBearing.js';

export const characterRouter = Router();
characterRouter.use(requireAuth);
const log = createLogger('character');

// userId → last recorded eve system id — used to detect jumps
const lastSeenSystem = new Map<number, number>();

// ESI's `/characters/{id}/online/` is notoriously stale on log-out — the
// `online` flag often keeps returning true for many minutes (sometimes
// hours) after the character actually logged off. Cross-checking against
// `last_login` vs `last_logout` catches that case: those timestamps update
// immediately on transition, while `online` lags behind CCP's cache.
//
// Rule: a character is only really online when ESI says they are AND their
// last_login is at or after their last_logout. Any other shape → offline.
interface EsiOnlineResponse {
  online?:      boolean;
  last_login?:  string;
  last_logout?: string;
  logins?:      number;
}
function isReallyOnline(data: EsiOnlineResponse): boolean {
  if (!data?.online) return false;
  // If either timestamp is missing we trust `online` as-is — the cross-
  // check only catches the specific "online=true but logged out more
  // recently" staleness pattern.
  if (!data.last_login || !data.last_logout) return true;
  const login  = new Date(data.last_login).getTime();
  const logout = new Date(data.last_logout).getTime();
  if (!Number.isFinite(login) || !Number.isFinite(logout)) return true;
  return login >= logout;
}

// ── Cached ESI reads ─────────────────────────────────────────────────────────
// A character's online+location (and ship) is read on every location poll AND
// for every online alt in account-locations. ESI already caches these ~5 s, so a
// short per-character cache is lossless — it just collapses the token + ESI
// round-trips (and matching DB item lookup) when the same character is read
// repeatedly inside the window: several tabs, the account-locations fan-out, an
// alt watched from two places. Scales the per-poll ESI cost down as the user base
// grows. The side effects (jump events, last_known) still run per request.
type EsiLoc =
  | { status: 'offline' }
  | { status: 'online'; solarSystemId: number | null; docked?: boolean; expiresAt?: number }
  // A failed ESI read: says nothing about where the character is.
  | { status: 'error' }
  // No usable token (revoked / expired refresh): treated as offline.
  | { status: 'noToken' };
// itemId is the ship's unique item id, not its type. It's what tells a flight
// apart from a teleport: fly a hole and it's the same hull, die or clone-jump
// and you wake in a DIFFERENT one — including pod to pod, where the type alone
// is identical and says nothing.
type ShipInfo = { itemId: number | null; typeId: number; typeName: string; shipName: string; mass: number | null };

const esiLocCache = new TtlCache<number, EsiLoc>(5_000, 60_000);      // keyed by characterId
// Online is checked before every location read but changes rarely, and ESI
// itself caches it for 60s, so it's kept for 30s: logging off or on still shows
// within half a minute, and each location read costs one ESI call, not two.
const esiOnlineCache = new TtlCache<number, boolean>(30_000, 120_000);
const esiLocInflight = new Map<number, Promise<EsiLoc>>();            // dedupe concurrent reads
const esiShipCache = new TtlCache<number, ShipInfo | null>(5_000, 60_000);
const esiShipInflight = new Map<number, Promise<ShipInfo | null>>();

// Online + current system for a character. Real 'online'/'offline' outcomes are
// cached; a transient ESI failure returns 'error' and is NOT cached, so recovery
// is immediate. A network failure rejects.
async function readEsiLocation(userId: number, characterId: number): Promise<EsiLoc> {
  const hit = esiLocCache.get(characterId);
  // Kept only until ESI's own copy expires, not a flat 5s on top of it: stacked,
  // the two caches could hide a short visit to a system (jump in, jump back).
  const expiresAt = hit?.meta?.expiresAt;
  if (hit && !(typeof expiresAt === 'number' && expiresAt <= Date.now())) return hit.value;
  const existing = esiLocInflight.get(characterId);
  if (existing) return existing;
  const p = (async (): Promise<EsiLoc> => {
    let token: string;
    try { token = await getValidToken(userId, [SCOPE.online, SCOPE.location]); }
    catch { return { status: 'noToken' }; }
    let online = esiOnlineCache.get(characterId)?.value;
    if (online === undefined) {
      const onlineRes = await esiFetch(`https://esi.evetech.net/latest/characters/${characterId}/online/`,
        { headers: { Authorization: `Bearer ${token}` } });
      if (!onlineRes.ok) return { status: 'error' };
      online = isReallyOnline(await onlineRes.json() as EsiOnlineResponse);
      esiOnlineCache.set(characterId, online);
    }
    if (!online) return { status: 'offline' };
    const locRes = await esiFetch(`https://esi.evetech.net/latest/characters/${characterId}/location/`,
      { headers: { Authorization: `Bearer ${token}` } });
    if (!locRes.ok) return { status: 'error' };
    // station_id / structure_id are present only while docked. Kept because a
    // clone jump needs a station or structure at BOTH ends, and you cannot
    // traverse a wormhole docked — see the jump tracker, which uses this to
    // tell a clone jump from a flown connection. No extra scope: read_location
    // already returns them.
    const { solar_system_id, station_id, structure_id } =
      await locRes.json() as { solar_system_id: number; station_id?: number; structure_id?: number };
    return {
      status: 'online',
      solarSystemId: solar_system_id,
      docked: station_id != null || structure_id != null,
      expiresAt: Date.parse(locRes.headers.get('expires') ?? ''),
    };
  })();
  esiLocInflight.set(characterId, p);
  try {
    const val = await p;
    if (val.status === 'offline' || (val.status === 'online' && val.solarSystemId != null)) {
      esiLocCache.set(characterId, val, { expiresAt: val.status === 'online' ? val.expiresAt : undefined });
    }
    return val;
  } finally {
    esiLocInflight.delete(characterId);
  }
}

// The character's current ship resolved to SDE type name + mass. Only successful
// reads are cached.
export async function readEsiShip(userId: number, characterId: number): Promise<ShipInfo | null> {
  const hit = esiShipCache.get(characterId);
  if (hit) return hit.value;
  const existing = esiShipInflight.get(characterId);
  if (existing) return existing;
  const p = (async (): Promise<ShipInfo | null> => {
    let token: string;
    try { token = await getValidToken(userId, [SCOPE.ship]); } catch { return null; }
    const shipRes = await esiFetch(`https://esi.evetech.net/latest/characters/${characterId}/ship/`,
      { headers: { Authorization: `Bearer ${token}` } });
    if (!shipRes.ok) return null;
    const shipData = await shipRes.json() as { ship_type_id: number; ship_name: string; ship_item_id?: number };
    const { rows } = await db.query<{ name: string; mass: string | null }>(
      `SELECT name, mass FROM item_types WHERE id = $1`, [shipData.ship_type_id]);
    const massNum = rows[0]?.mass == null ? null : Number(rows[0].mass);
    return {
      itemId:   typeof shipData.ship_item_id === 'number' ? shipData.ship_item_id : null,
      typeId:   shipData.ship_type_id,
      typeName: rows[0]?.name ?? `Type ${shipData.ship_type_id}`,
      shipName: shipData.ship_name,
      mass:     massNum != null && Number.isFinite(massNum) ? massNum : null,
    };
  })();
  esiShipInflight.set(characterId, p);
  try {
    const val = await p;
    if (val) esiShipCache.set(characterId, val);
    return val;
  } finally {
    esiShipInflight.delete(characterId);
  }
}

// Read a character's live location (online + current system + ship) by Nexum
// user id. Records a jump + persists last_known_system keyed by userId, so
// reading any of an account's characters keeps its profile fresh.
// Thrown when ESI couldn't be read. The routes answer 503 rather than
// "offline": the jump tracker forgets the pilot's previous system on an offline
// answer, so one failed read mid-trip used to drop the next jump (or, with
// "don't track K-space", the whole K-space visit). On an error the client keeps
// its last reading instead.
class LocationUnavailable extends Error {}

type LocationPayload =
  | { online: false }
  | { online: true; system: Record<string, unknown> | null; ship: ShipInfo | null;
      /** Docked in a station or structure. A clone jump needs one at both
       *  ends, so the jump tracker uses this to tell one from a flown hop. */
      docked: boolean };

async function getLocationPayload(userId: number): Promise<LocationPayload> {
  const { rows: userRows } = await db.query<{ character_id: number }>(
    `SELECT character_id FROM users WHERE id = $1`, [userId]);
  if (!userRows.length) return { online: false };
  const characterId = userRows[0].character_id;

  const loc = await readEsiLocation(userId, characterId);
  if (loc.status === 'error') throw new LocationUnavailable('ESI location unavailable');
  if (loc.status === 'noToken') return { online: false };
  if (loc.status === 'offline') { lastSeenSystem.delete(userId); return { online: false }; }

  const ship = await readEsiShip(userId, characterId);
  if (loc.solarSystemId == null) return { online: true, system: null, ship, docked: loc.docked ?? false };

  // Jump event + last-known persistence, keyed per character.
  const prevSys = lastSeenSystem.get(userId);
  if (prevSys !== undefined && prevSys !== loc.solarSystemId) {
    db.query(`INSERT INTO user_events (user_id, event_type) VALUES ($1, 'jump')`, [userId]).catch(console.error);
  }
  if (prevSys !== loc.solarSystemId) {
    // Awaited, not fire-and-forget: a contributor's tracked add is checked
    // against last_known_system_id (contributorIsAtSystem), and the client
    // posts that add as soon as this response says they moved. Answering first
    // would race the write and get the add refused. Only runs on a move.
    await db.query(`UPDATE users SET last_known_system_id = $1, last_known_system_at = NOW() WHERE id = $2`,
      [loc.solarSystemId, userId]).catch(console.error);
  }
  lastSeenSystem.set(userId, loc.solarSystemId);

  // Liveness + ship for the Pilots Online panel. Throttled to once a minute:
  // this path runs every 5 s per active pilot, and the panel only needs to know
  // they were around recently, not to the second. Fire-and-forget — a failed
  // touch must never affect the location read that the map depends on.
  db.query(
    `UPDATE users
        SET last_seen_at    = NOW(),
            ship_type_id    = $2,
            ship_name       = $3,
            ship_type_name  = $4
      WHERE id = $1
        AND (last_seen_at IS NULL OR last_seen_at < NOW() - interval '1 minute')`,
    [userId, ship?.typeId ?? null, ship?.shipName ?? null, ship?.typeName ?? null],
  ).catch(() => { /* best-effort liveness */ });

  const { rows } = await db.query(
    `SELECT s.id AS "eveSystemId", s.name, s.class AS "systemClass",
            COALESCE(s.effect, 'none') AS effect, s.statics,
            r.name AS "regionName", r.npc_type AS "npcType",
            s.pos2d_x AS px, s.pos2d_y AS py
     FROM solar_systems s
     LEFT JOIN map_regions r ON r.id = s.region_id
     WHERE s.id = $1`,
    [loc.solarSystemId],
  );
  return { online: true, system: rows.length ? await withBearing(rows[0]) : null, ship, docked: loc.docked ?? false };
}

// GET /api/character/location — the active character's location.
// ESI unreadable: an error answer, a network failure or a timeout.
const isTransient = (err: unknown): boolean =>
  err instanceof LocationUnavailable
  || (err instanceof TypeError && err.message === 'fetch failed')
  || (err instanceof Error && err.name === 'TimeoutError');

function sendLocationError(res: Response, err: unknown, logMsg: string): void {
  if (isTransient(err)) {
    res.status(503).json({ error: 'Location unavailable' });
    return;
  }
  log.error(logMsg, err);
  res.status(500).json({ error: 'Failed to get location' });
}

characterRouter.get('/location', async (req, res) => {
  try {
    res.json(await getLocationPayload(req.session.userId!));
  } catch (err) {
    sendLocationError(res, err, 'Location check failed:');
  }
});

// GET /api/character/:userId/location — location of another character on the
// SAME account. Used to centre/route from an alt that isn't logged into Nexum
// (e.g. a scout sitting on the chain exit). Authorised by owner ownership; a
// revoked/expired alt token degrades to { online: false } rather than erroring.
characterRouter.get('/:targetUserId/location', async (req, res) => {
  const targetUserId = Number(req.params.targetUserId);
  if (!Number.isInteger(targetUserId)) { res.status(400).json({ error: 'Invalid user id' }); return; }
  // Your own session character is always authorised — identical to
  // /api/character/location. The per-tab acting-character model resolves every
  // tab's location by explicit id (including the default = your own char), so
  // this path must work without depending on owner_id being populated.
  if (targetUserId === req.session.userId) {
    try {
      res.json(await getLocationPayload(targetUserId));
    } catch (err) {
      sendLocationError(res, err, 'Location check failed:');
    }
    return;
  }
  const ownerId = await resolveOwnerId(req);
  if (ownerId == null) { res.status(401).json({ error: 'Not authenticated' }); return; }
  const { rows } = await db.query<{ owner_id: number | null }>(
    `SELECT owner_id FROM users WHERE id = $1`, [targetUserId]);
  if (!rows.length || rows[0].owner_id !== ownerId) { res.status(403).json({ error: 'Not your character' }); return; }
  try {
    res.json(await getLocationPayload(targetUserId));
  } catch (err) {
    if (isTransient(err)) { res.status(503).json({ error: 'Location unavailable' }); return; }
    log.error(`Location check failed for character ${targetUserId}:`, err);
    res.json({ online: false });
  }
});

// Lightweight current-system read for the map markers: online + system only (no
// ship, no jump event — background detection mustn't inflate stats). Refreshes
// last_known as a free side effect. Uses the shared cached ESI read, so the
// account-locations fan-out is cheap even with many alts / tabs.
async function readCharacterSystem(userId: number, characterId: number): Promise<{ online: boolean; eveSystemId: number; name: string; systemClass: string | null } | null> {
  const loc = await readEsiLocation(userId, characterId);
  if (loc.status !== 'online' || loc.solarSystemId == null) return null;
  db.query(`UPDATE users SET last_known_system_id = $1, last_known_system_at = NOW()
              WHERE id = $2 AND last_known_system_id IS DISTINCT FROM $1`,
    [loc.solarSystemId, userId]).catch(() => {});
  const { rows } = await db.query<{ eveSystemId: number; name: string; systemClass: string | null }>(
    `SELECT id AS "eveSystemId", name, class AS "systemClass" FROM solar_systems WHERE id = $1`, [loc.solarSystemId]);
  return rows.length ? { online: true, eveSystemId: rows[0].eveSystemId, name: rows[0].name, systemClass: rows[0].systemClass } : null;
}

// GET /api/character/account-locations — where each of the account's OTHER
// characters currently is (live when online, else their last known system), so
// the map can show your alts. The active character has its own you-are-here.
// GET /api/character/pilots-online — everyone in the caller's corp (or alliance
// on an alliance install) seen recently, with where they were and what they were
// flying.
//
// "Online" here means "recently seen by Nexum", inferred from last_seen_at
// rather than asked of ESI: a live check would be one ESI call per corp member
// per viewer, which is exactly the fan-out the rate limiting exists to prevent.
// The honest reading of a row is "was here N minutes ago", which is why the
// client shows the age rather than a bare green dot.
//
// Anyone with "hide my presence" set is left out. Hiding from the map but
// appearing on a list of everyone's whereabouts would make that setting a lie.
const PILOTS_ONLINE_WINDOW_MIN = 5;

// EVE allocates NPC corporation ids below 2,000,000; player corporations start
// at 98,000,000. The rookie/starter corps in that range hold tens of thousands
// of unrelated pilots, so an NPC corp is not an organisation and must never be
// treated as one for presence.
const MIN_PLAYER_CORP_ID = 2_000_000;

// ── Clone locations ──────────────────────────────────────────────────────────
// Where a character's medical clone and jump clones are. Two consumers: the
// Clones panel, and location tracking — which needs to know a clone jump from a
// flown jump so a death clone stops drawing a wormhole between the system you
// left and the one you woke up in.
//
// ESI gives a location_id, not a system, so each has to be resolved. Stations
// come from the SDE table; structures from the corp's synced list, falling back
// to ESI with the character's own token (esi-universe.read_structures, which we
// already request) — a pilot can virtually always see the structure their own
// clone is sitting in, including a private one we'd otherwise know nothing about.
interface EsiClones {
  home_location?: { location_id?: number; location_type?: string };
  jump_clones?: Array<{ jump_clone_id: number; location_id: number; location_type: string; name?: string; implants?: number[] }>;
  last_clone_jump_date?: string;
}

const clonesCache = new TtlCache<number, unknown>(120_000, 600_000);  // ESI caches /clones/ ~2 min

// Drop everything cached for a character read with its token. Called when a
// login records a new set of scopes: a pilot who just took Clones (or Ship)
// away must not keep seeing what was read while it was allowed.
export function forgetCharacterCaches(userId: number, characterId: number): void {
  clonesCache.delete(userId);
  esiShipCache.delete(characterId);
}

async function locationToSystemId(
  userId: number, locationId: number | undefined, locationType: string | undefined,
): Promise<number | null> {
  if (!locationId) return null;
  if (locationType === 'station') {
    const { rows } = await db.query<{ s: number | null }>(
      `SELECT solar_system_id AS s FROM npc_stations WHERE station_id = $1`, [locationId]);
    if (rows[0]?.s != null) return rows[0].s;
    try {
      const r = await esiFetch(`https://esi.evetech.net/latest/universe/stations/${locationId}/`);
      if (r.ok) return (await r.json() as { system_id?: number }).system_id ?? null;
    } catch { /* fall through */ }
    return null;
  }
  if (locationType === 'structure') {
    const { rows } = await db.query<{ s: number | null }>(
      `SELECT solar_system_id AS s FROM structures WHERE structure_id = $1`, [locationId]);
    if (rows[0]?.s != null) return rows[0].s;
    try {
      const token = await getValidToken(userId, [SCOPE.universeStructures]);
      const r = await esiFetch(`https://esi.evetech.net/latest/universe/structures/${locationId}/`,
        { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) return (await r.json() as { solar_system_id?: number }).solar_system_id ?? null;
    } catch { /* no docking access / gone — leave unresolved */ }
    return null;
  }
  return null;   // item_hangar and anything new: not a place we can map
}

characterRouter.get('/clones', async (req, res) => {
  const userId = req.session.userId;
  if (!userId) { res.status(401).json({ error: 'Not authenticated' }); return; }

  // Deployment hasn't opted into the scope, so we never asked for it and no
  // token has it. Answered as a normal payload with enabled:false rather than
  // an error — the panel can then say "not enabled here" instead of telling
  // people to sign in again, which wouldn't help.
  if (!config.cloneScope) {
    res.json({ enabled: false, lastCloneJumpDate: null, home: null, jumpClones: [] });
    return;
  }

  const hit = clonesCache.get(userId);
  if (hit) { res.json(hit.value); return; }

  try {
    const { rows: userRows } = await db.query<{ character_id: number }>(
      `SELECT character_id FROM users WHERE id = $1`, [userId]);
    if (!userRows.length) { res.status(404).json({ error: 'User not found' }); return; }

    let token: string;
    try { token = await getValidToken(userId, [SCOPE.clones]); }
    catch (err) {
      // Same answer as ESI's own 403 below: the panel offers a fresh login.
      if (isScopeMissing(err)) { res.status(403).json({ error: 'scope_missing', status: 403 }); return; }
      throw err;
    }
    const r = await esiFetch(
      `https://esi.evetech.net/latest/characters/${userRows[0].character_id}/clones/`,
      { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) {
      // 403 here means the session predates the clones scope — the caller shows
      // a re-login prompt rather than an empty panel that looks like "no clones".
      res.status(r.status === 403 ? 403 : 502)
         .json({ error: r.status === 403 ? 'scope_missing' : 'esi_failed', status: r.status });
      return;
    }
    const data = await r.json() as EsiClones;

    const homeSystemId = await locationToSystemId(userId, data.home_location?.location_id, data.home_location?.location_type);
    const jumps = await Promise.all((data.jump_clones ?? []).map(async (jc) => ({
      id:          jc.jump_clone_id,
      name:        jc.name ?? null,
      implantIds:  jc.implants ?? [],
      systemId:    await locationToSystemId(userId, jc.location_id, jc.location_type),
    })));

    // Implant NAMES come from the SDE, not another ESI call. The type ids are
    // already in the /clones/ payload under esi-clones.read_clones — the separate
    // read_implants scope is for the ACTIVE clone's implants, which this panel
    // doesn't show, so it isn't needed.
    const implantIds = [...new Set(jumps.flatMap((j) => j.implantIds))];
    const implantName = new Map<number, string>();
    if (implantIds.length) {
      const { rows } = await db.query<{ id: number; name: string }>(
        `SELECT id, name FROM item_types WHERE id = ANY($1::int[])`, [implantIds]);
      for (const r of rows) implantName.set(r.id, r.name);
    }

    // Enrich every resolved system in one query.
    const ids = [homeSystemId, ...jumps.map((j) => j.systemId)].filter((x): x is number => x != null);
    const byId = new Map<number, { name: string; systemClass: string | null; regionName: string | null }>();
    if (ids.length) {
      const { rows } = await db.query<{ id: number; name: string; systemClass: string | null; regionName: string | null }>(
        `SELECT s.id, s.name, s.class AS "systemClass", r.name AS "regionName"
           FROM solar_systems s LEFT JOIN map_regions r ON r.id = s.region_id
          WHERE s.id = ANY($1::int[])`, [ids]);
      for (const row of rows) byId.set(row.id, row);
    }
    const enrich = (id: number | null) => (id == null ? null : { eveSystemId: id, ...(byId.get(id) ?? { name: null, systemClass: null, regionName: null }) });

    const payload = {
      enabled: true,
      lastCloneJumpDate: data.last_clone_jump_date ?? null,
      home: enrich(homeSystemId),
      jumpClones: jumps.map((j) => ({
        id:     j.id,
        name:   j.name,
        system: enrich(j.systemId),
        // Sorted by name so the list reads consistently; an id the SDE doesn't
        // know (a very new implant) still shows rather than vanishing.
        implants: j.implantIds
          .map((id) => ({ typeId: id, name: implantName.get(id) ?? `Type ${id}` }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      })),
    };
    clonesCache.set(userId, payload);
    res.json(payload);
  } catch (err) {
    log.error('clones read failed:', err);
    res.status(500).json({ error: 'Failed to read clones' });
  }
});

characterRouter.get('/pilots-online', async (req, res) => {
  const me = req.session;
  if (!me.userId) { res.status(401).json({ error: 'Not authenticated' }); return; }

  // Presence is an ORG feature: it only means anything where Nexum is deployed
  // for a corp or an alliance. This used to fall back to the caller's corp_id
  // whichever way the install was configured, which on a PUBLIC install grouped
  // unrelated strangers by their in-game corp and showed each of them the
  // others' ship and current system. In EVE a pilot's current system is hunting
  // intel, so that is a leak and not a cosmetic bug.
  //
  // Scope only to an org the install is actually deployed for; anything else
  // lists nobody. NPC corps never count, even on a corp install: EVE's starter
  // corps hold tens of thousands of pilots with no relationship to each other.
  const useAlliance = config.allianceMode && me.userAllianceId != null;
  const scopeCol    = useAlliance ? 'alliance_id' : 'corp_id';
  const scopeVal    = useAlliance ? me.userAllianceId
                    : (config.corpMode ? me.userCorpId : null);
  if (scopeVal == null) { res.json([]); return; }
  if (!useAlliance && scopeVal < MIN_PLAYER_CORP_ID) { res.json([]); return; }

  try {
    const { rows } = await db.query(
      `SELECT u.character_id                       AS "characterId",
              u.character_name                     AS "characterName",
              u.ship_type_name                     AS "shipTypeName",
              u.ship_name                          AS "shipName",
              u.last_seen_at                       AS "lastSeenAt",
              u.last_known_system_at               AS "lastMovedAt",
              s.id                                 AS "eveSystemId",
              s.name                               AS "systemName",
              s.class                              AS "systemClass",
              r.name                               AS "regionName"
         FROM users u
         LEFT JOIN solar_systems s ON s.id = u.last_known_system_id
         LEFT JOIN map_regions   r ON r.id = s.region_id
        WHERE u.${scopeCol} = $1
          AND u.id <> $2
          AND u.blocked = FALSE
          AND u.last_seen_at > NOW() - ($3 || ' minutes')::interval
          AND COALESCE(u.ui_settings->>'nexum.presence.hidden', 'false') <> 'true'
        ORDER BY u.last_seen_at DESC`,
      [scopeVal, me.userId, String(PILOTS_ONLINE_WINDOW_MIN)],
    );
    res.json(rows);
  } catch (err) {
    log.error('pilots-online failed:', err);
    res.status(500).json({ error: 'Failed to load pilots' });
  }
});

characterRouter.get('/account-locations', async (req, res) => {
  const ownerId = await resolveOwnerId(req);
  if (ownerId == null) { res.json({ characters: [] }); return; }
  const { rows } = await db.query<{ id: number; characterId: number; characterName: string; lksId: number | null; lksName: string | null; lksClass: string | null }>(
    `SELECT u.id, u.character_id AS "characterId", u.character_name AS "characterName",
            u.last_known_system_id AS "lksId", s.name AS "lksName", s.class AS "lksClass"
       FROM users u LEFT JOIN solar_systems s ON s.id = u.last_known_system_id
      WHERE u.owner_id = $1 AND u.id <> $2`,
    [ownerId, req.session.userId],
  );
  const characters = await Promise.all(rows.map(async (r) => {
    let online = false;
    let eveSystemId: number | null = null;
    let systemName: string | null = null;
    let systemClass: string | null = null;
    try {
      const cur = await readCharacterSystem(r.id, r.characterId);
      if (cur) { online = true; eveSystemId = cur.eveSystemId; systemName = cur.name; systemClass = cur.systemClass; }
    } catch { /* dead/revoked token — fall back to last known */ }
    if (eveSystemId == null && r.lksId != null) { eveSystemId = Number(r.lksId); systemName = r.lksName; systemClass = r.lksClass; }
    return { charId: r.id, characterId: r.characterId, characterName: r.characterName, online, eveSystemId, systemName, systemClass };
  }));
  res.json({ characters: characters.filter((c) => c.eveSystemId != null) });
});

// One autopilot call for one character. The outcome is the per-character
// result the multi-character form reports.
type WaypointOutcome = 'ok' | 'offline' | 'no_scope' | 'token_expired' | 'esi_error';

async function sendWaypoint(
  userId: number, params: URLSearchParams,
): Promise<Exclude<WaypointOutcome, 'offline'>> {
  let token: string;
  try { token = await getValidToken(userId, [SCOPE.waypoint]); }
  catch (err) { return isScopeMissing(err) ? 'no_scope' : 'token_expired'; }
  const esiRes = await esiFetch(
    `https://esi.evetech.net/latest/ui/autopilot/waypoint/?${params}`,
    { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
  );
  if (esiRes.ok) return 'ok';
  // 401: the token no longer works. 403: it works but was never granted the
  // waypoint scope -- a character linked before it was added. Both are fixed
  // by logging that character in again.
  if (esiRes.status === 401 || esiRes.status === 403) return 'no_scope';
  return 'esi_error';
}

// Most characters one request will act on. A multiboxer runs a handful; this
// only stops a malformed request fanning out.
const MAX_WAYPOINT_TARGETS = 50;

// POST /api/character/waypoint
//
// Without `to`, sets the waypoint for the signed-in character, as it always has.
// With `to` -- 'allOnline', or a list of users.id -- sets it for several of the
// account's own characters at once, each plotting its own route from where it
// is. Characters that aren't logged in are skipped (ESI only takes waypoints
// for a character in game), and the answer says what happened to each.
characterRouter.post('/waypoint', async (req, res) => {
  const { destinationId, addToBeginning = false, clearOtherWaypoints = false, to } =
    req.body as { destinationId?: unknown; addToBeginning?: boolean; clearOtherWaypoints?: boolean; to?: unknown };

  // EVE destination IDs are positive 32-bit integers (solar systems, stations,
  // structures). Coerce + range-check to keep arbitrary strings out of the ESI
  // URL.
  const destNum = typeof destinationId === 'number' ? destinationId : Number(destinationId);
  if (!Number.isInteger(destNum) || destNum <= 0 || destNum > 2_147_483_647) {
    res.status(400).json({ error: 'destinationId must be a positive integer' });
    return;
  }
  const params = new URLSearchParams({
    add_to_beginning:     String(addToBeginning),
    clear_other_waypoints: String(clearOtherWaypoints),
    destination_id:       String(destNum),
  });

  if (to === undefined) {
    const { rows } = await db.query<{ character_id: number }>(
      `SELECT character_id FROM users WHERE id = $1`,
      [req.session.userId],
    );
    if (!rows.length) { res.status(404).json({ error: 'User not found' }); return; }
    try {
      const outcome = await sendWaypoint(req.session.userId!, params);
      if (outcome === 'token_expired') { res.status(500).json({ error: 'Failed to set waypoint' }); return; }
      // The character hasn't allowed waypoints (or its token predates the
      // scope): the app offers to enable it rather than a bare failure.
      if (outcome === 'no_scope') { res.status(403).json({ error: 'scope_missing', group: 'waypoints' }); return; }
      if (outcome !== 'ok') { res.status(502).json({ error: 'ESI rejected the waypoint' }); return; }
      res.json({ ok: true });
    } catch (err) {
      log.error('Waypoint set failed:', err);
      res.status(500).json({ error: 'Failed to set waypoint' });
    }
    return;
  }

  const requested = to === 'allOnline' ? null
    : Array.isArray(to) && to.length > 0 && to.length <= MAX_WAYPOINT_TARGETS
      && to.every((n) => Number.isInteger(n) && n > 0) ? new Set(to as number[])
    : undefined;
  if (requested === undefined) {
    res.status(400).json({ error: `to must be 'allOnline' or a list of up to ${MAX_WAYPOINT_TARGETS} character ids` });
    return;
  }

  // The account's characters: every one sharing the caller's owner, or just the
  // caller on a session that predates accounts. Never anyone else's.
  const ownerId = await resolveOwnerId(req);
  const { rows: account } = await db.query<{ id: number; characterId: number; characterName: string }>(
    `SELECT id, character_id AS "characterId", character_name AS "characterName"
       FROM users
      WHERE (id = $1 OR ($2::int IS NOT NULL AND owner_id = $2)) AND blocked = FALSE
      ORDER BY (id = $1) DESC, character_name`,
    [req.session.userId, ownerId],
  );
  if (requested && [...requested].some((id) => !account.some((c) => c.id === id))) {
    res.status(403).json({ error: 'You can only set waypoints for your own characters' });
    return;
  }
  const targets = requested ? account.filter((c) => requested.has(c.id)) : account;

  const results = await Promise.all(targets.map(async (c) => {
    let outcome: WaypointOutcome;
    try {
      // An error from the online check (no read_online scope, say) isn't proof
      // the character is offline, so the waypoint is tried anyway and its own
      // answer reported.
      const loc = await readEsiLocation(c.id, c.characterId);
      outcome = loc.status === 'offline' ? 'offline' : await sendWaypoint(c.id, params);
    } catch (err) {
      log.warn(`Waypoint for ${c.characterName} failed:`, err);
      outcome = 'esi_error';
    }
    return { charId: c.id, characterId: c.characterId, characterName: c.characterName, status: outcome };
  }));
  res.json({ results });
});

// GET /api/character/online
characterRouter.get('/online', async (req, res) => {
  try {
    const { rows } = await db.query<{ character_id: number }>(
      `SELECT character_id FROM users WHERE id = $1`,
      [req.session.userId],
    );
    if (!rows.length) { res.status(404).json({ error: 'User not found' }); return; }

    let token: string;
    try { token = await getValidToken(req.session.userId!, [SCOPE.online]); }
    catch (err) {
      if (isScopeMissing(err)) { res.json({ online: null, scopeMissing: true }); return; }
      throw err;
    }
    const characterId = rows[0].character_id;

    const esiRes = await esiFetch(
      `https://esi.evetech.net/latest/characters/${characterId}/online/`,
      { headers: { Authorization: `Bearer ${token}` } },
    );

    // 401 = token invalid/no scopes, 403 = token valid but scope missing
    if (esiRes.status === 401 || esiRes.status === 403) {
      res.json({ online: null, scopeMissing: true });
      return;
    }

    if (!esiRes.ok) {
      const body = await esiRes.text();
      log.error(`ESI online check: ${esiRes.status}`, body);
      res.status(502).json({ error: `ESI returned ${esiRes.status}` });
      return;
    }

    const data = await esiRes.json() as EsiOnlineResponse;
    const resolved = isReallyOnline(data);
    // Pass `lastLogin` through to the client so the toolbar can show a
    // session-start timestamp in its tooltip. Useful for spotting orphan
    // TQ sessions ("online since 4 hours ago even though I logged out").
    res.json({ online: resolved, lastLogin: data?.last_login ?? null });
  } catch (err) {
    log.error('Online check failed:', err);
    res.status(500).json({ error: 'Failed to check online status' });
  }
});

// ── Fleet ─────────────────────────────────────────────────────────────────

interface FleetMember {
  character_id:    number;
  character_name?: string;
  solar_system_id: number;
}

// Cache of /fleets/{id}/members keyed by fleet_id.
//
// ESI's /fleets/{id}/members endpoint is fleet-boss-only. Wing/squad
// commanders and regular members get 403. So in a fleet where only the
// boss is using Nexum, the boss's poll populates this cache and every
// other fleet member's request reads from it — even though their own
// ESI call would have been rejected.
//
// TTL is short (matches ESI's cache header) but stale entries are kept
// around longer via .peek() so non-boss members still see fleet positions
// between the boss's polls.
// FRESH = "trust without re-fetching". STALE = "still usable when a
// re-fetch isn't an option". Constructor TTL is set to STALE so the
// cache's built-in 2×TTL sweep keeps entries around long enough for
// non-boss members to read them; freshness within that window is
// decided manually via fetchedAt below.
const FLEET_FRESH_MS = 5_000;
const FLEET_STALE_MS = 120_000;
const fleetMembersCache = new TtlCache<string, FleetMember[]>(FLEET_STALE_MS, 5 * 60 * 1000);

// GET /api/character/fleet
// Returns the character's current fleet members + their systems if in one.
// Falls back to { inFleet: false, members: [] } when the character isn't
// in a fleet or hasn't granted the esi-fleets.read_fleet.v1 scope.
characterRouter.get('/fleet', async (req, res) => {
  try {
    const { rows: userRows } = await db.query<{ character_id: number }>(
      `SELECT character_id FROM users WHERE id = $1`,
      [req.session.userId],
    );
    if (!userRows.length) { res.status(404).json({ error: 'User not found' }); return; }

    let token: string;
    try { token = await getValidToken(req.session.userId!, [SCOPE.fleet]); }
    catch (err) {
      // Same as ESI's own 403 below: no fleet to show.
      if (isScopeMissing(err)) { res.json({ inFleet: false, members: [] }); return; }
      throw err;
    }
    const characterId = userRows[0].character_id;

    // 1) Which fleet (if any) is this character in? ESI returns 404 when
    //    the character isn't in a fleet — that's expected, not an error.
    const fleetRes = await esiFetch(
      `https://esi.evetech.net/latest/characters/${characterId}/fleet/`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (fleetRes.status === 404) { res.json({ inFleet: false, members: [] }); return; }
    if (!fleetRes.ok) {
      // 403 = scope not granted or role insufficient; either way, just
      // hand back an empty fleet so the UI degrades silently.
      if (fleetRes.status === 403) { res.json({ inFleet: false, members: [] }); return; }
      log.warn(`fleet lookup failed: ${fleetRes.status}`);
      res.json({ inFleet: false, members: [] }); return;
    }
    const fleetInfo = await fleetRes.json() as { fleet_id: number; role?: string };
    const fleetKey  = String(fleetInfo.fleet_id);
    const isBoss    = fleetInfo.role === 'fleet_commander';

    // 2) Members. Two paths:
    //    - Boss: refresh from ESI when cache is stale, otherwise serve fresh.
    //    - Non-boss: serve whatever's in the cache (fresh or stale), don't
    //      try to refresh — ESI will 403. The boss's polling keeps the
    //      cache warm for everyone.
    let members: FleetMember[] | null = null;
    const entry  = fleetMembersCache.peek(fleetKey);
    const age    = entry ? Date.now() - entry.fetchedAt : Infinity;
    const isFresh = entry !== null && age < FLEET_FRESH_MS;
    const isStale = entry !== null && age < FLEET_STALE_MS;

    if (isFresh && entry) {
      members = entry.value;
    } else if (isBoss) {
      const memRes = await esiFetch(
        `https://esi.evetech.net/latest/fleets/${fleetInfo.fleet_id}/members/`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (memRes.ok) {
        const raw = await memRes.json() as Array<{ character_id: number; solar_system_id: number }>;
        members = raw.map((m) => ({
          character_id:    m.character_id,
          solar_system_id: m.solar_system_id,
        }));
        fleetMembersCache.set(fleetKey, members);
      } else {
        if (memRes.status !== 403 && memRes.status !== 404) {
          log.warn(`fleet members lookup failed: ${memRes.status}`);
        }
        // ESI hiccup — fall back to stale if we still have it.
        if (isStale && entry) members = entry.value;
      }
    } else if (isStale && entry) {
      // Non-boss path: ride along on whatever the boss most recently cached.
      members = entry.value;
    }
    if (!members) {
      res.json({ inFleet: true, members: [] }); return;
    }

    // 3) Resolve names — entity_names cache makes this effectively free
    //    after the first time we see each member.
    const names = await resolveEntityNames(members.map((m) => m.character_id));

    // 4) Resolve each member's solar-system name from the SDE so the client can
    //    show a location even for w-space (which has no stargate route, so the
    //    route lookup can't supply a name). One batch query, deduped.
    const sysIds = [...new Set(members.map((m) => m.solar_system_id))];
    const { rows: sysRows } = await db.query<{ id: number; name: string }>(
      `SELECT id, name FROM solar_systems WHERE id = ANY($1)`, [sysIds],
    );
    const sysName = new Map(sysRows.map((r) => [Number(r.id), r.name]));

    const enriched = members.map((m) => ({
      ...m,
      character_name:    names.get(m.character_id)?.name,
      solar_system_name: sysName.get(m.solar_system_id) ?? null,
    }));

    res.json({ inFleet: true, members: enriched });
  } catch (err) {
    log.error('Fleet lookup failed:', err);
    res.status(500).json({ error: 'Failed to get fleet' });
  }
});
