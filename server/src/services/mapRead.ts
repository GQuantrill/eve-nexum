import { db } from '../db.js';
import { config } from '../config.js';
import { RESERVATION_HOURS } from './chainNumber.js';

// Shared map READ queries — the single source of truth behind both the
// cookie-authed map routes and the external /api/v1 key-authed routes. Pure
// data loaders: no req/res, no access checks (callers gate with getMapAccess
// first). Keeping these here means the two surfaces can never drift in shape.

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// The full MapConnection column projection, single-sourced so every shape that
// reaches a client — the full map load, the share view, and the connection.add
// broadcast re-read — stays identical (they used to be three hand-copied lists
// that could drift, notably the "type" vs "whType" alias). A fixed constant,
// never interpolated with user input.
export const CONNECTION_COLS = `
  id, source_id AS "sourceId", target_id AS "targetId",
  source_handle AS "sourceHandle", target_handle AS "targetHandle",
  source_handle_locked AS "sourceHandleLocked", target_handle_locked AS "targetHandleLocked",
  connection_type AS "connectionType", mass_status AS "massStatus",
  time_status AS "timeStatus", size, wh_type AS "type",
  COALESCE(mass_used, 0)::float8 AS "massUsed",
  eol_at AS "eolAt", lifetime_expires_at AS "lifetimeExpiresAt", broken,
  flag_icon AS "flagIcon", flag_note AS "flagNote", flag_blink AS "flagBlink", flag_color AS "flagColor",
  source_signature_id AS "sourceSignatureId",
  target_signature_id AS "targetSignatureId",
  roll_plan AS "rollPlan",
  created_at AS "createdAt"
`;

export interface VisibleMapsParams {
  userId:         number;
  ownerId:        number | null;
  userCorpId:     number | null;
  userAllianceId: number | null;
  callerChar:     number | null;
}

// The list of maps visible to an account: personal (owner) maps, corp maps in
// the configured corp set, alliance maps in the configured alliance set, and
// any map (personal, corp, OR alliance) explicitly shared with the character,
// their corp, or their alliance. Identical query to GET /api/maps.
export async function listVisibleMaps(p: VisibleMapsParams) {
  // Corp maps the caller can see. Explicit corp deployment: the configured
  // corps (or just the caller's, unless CORP_MAP_SHARED). Alliance deployment
  // without a CORP_ID list: just the caller's own corp — a corp inside the
  // alliance keeps its corp maps corp-private.
  const visibleCorpIds = config.corpMode && config.corpIds.length > 0
    ? (config.corpMapShared ? config.corpIds : (p.userCorpId ? [p.userCorpId] : []))
    : (config.allianceMode && p.userCorpId ? [p.userCorpId] : []);
  // Alliance visibility mirrors corp: your own alliance by default, or every
  // listed alliance under ALLIANCE_MAP_SHARED (coalition mode).
  const visibleAllianceIds = config.allianceMode && config.allianceIds.length > 0
    ? (config.allianceMapShared ? config.allianceIds : (p.userAllianceId ? [p.userAllianceId] : []))
    : [];
  // -1 is an impossible owner id so the ownership clause matches nothing rather
  // than everything when ownerId is unknown.
  const ownerId = p.ownerId ?? -1;
  const { rows } = await db.query(
    `SELECT DISTINCT
            m.id,
            m.name,
            m.corp_id IS NOT NULL     AS "isCorpMap",
            m.alliance_id IS NOT NULL AS "isAllianceMap",
            (m.user_id <> $1 AND m.owner_id IS DISTINCT FROM $5::int
              AND (m.corp_id IS NULL OR NOT m.corp_id = ANY($2::int[]))
              AND (m.alliance_id IS NULL OR NOT m.alliance_id = ANY($6::int[]))
            ) AS "sharedWithMe",
            -- True iff the caller has an explicit CHARACTER-scoped grant (not a
            -- corp/alliance one, which belongs to the whole org). Only these can
            -- be self-removed via DELETE /:mapId/shares/mine.
            EXISTS (
              SELECT 1 FROM map_shares ms
               WHERE ms.map_id = m.id AND ms.target_character_id = $3
            ) AS "canLeaveShare",
            -- This account has left a map shared with its corp or alliance.
            -- Reported rather than filtered out: the switcher needs it to
            -- offer a way back, and an integration reading /api/v1 should not
            -- lose a map because a human tidied their own list.
            EXISTS (
              SELECT 1 FROM map_share_optouts o
               WHERE o.map_id = m.id AND o.owner_id = $5::int
            ) AS "hiddenByMe",
            m.locked,
            ou.character_name             AS "ownerName",
            m.allow_as_merge_source       AS "allowAsMergeSource",
            m.allow_as_merge_destination  AS "allowAsMergeDestination",
            m.lazy_remove_wormholes       AS "lazyRemoveWormholes",
            m.collapse_grace_hours        AS "collapseGraceHours",
            m.theme,
            m.last_active_at AS "lastActiveAt",
            m.created_at     AS "createdAt",
            m.updated_at     AS "updatedAt"
       FROM maps m
       JOIN users ou ON ou.id = m.user_id
       LEFT JOIN map_shares s ON s.map_id = m.id
            AND ( s.target_character_id = $3
               OR ($4::int IS NOT NULL AND s.target_corp_id = $4)
               OR ($7::int IS NOT NULL AND s.target_alliance_id = $7) )
      WHERE ((m.owner_id = $5::int OR m.user_id = $1) AND m.corp_id IS NULL AND m.alliance_id IS NULL)
         OR m.corp_id = ANY($2::int[])
         OR m.alliance_id = ANY($6::int[])
         OR s.id IS NOT NULL   -- any map (incl. corp/alliance) shared with me/my corp/my alliance
      ORDER BY "sharedWithMe", "isAllianceMap", "isCorpMap", m.name`,
    [p.userId, visibleCorpIds, p.callerChar, p.userCorpId, ownerId, visibleAllianceIds, p.userAllianceId],
  );
  return rows;
}

// Full map: meta + systems (with {x,y} folded into position) + connections.
// Returns null if the map row vanished between the access check and this load.
export async function loadFullMap(mapId: string) {
  const [mapRows, systems, connections, routes] = await Promise.all([
    db.query(
      `SELECT id, name, corp_id IS NOT NULL AS "isCorpMap",
              alliance_id IS NOT NULL AS "isAllianceMap", locked,
              allow_as_merge_source       AS "allowAsMergeSource",
              allow_as_merge_destination  AS "allowAsMergeDestination",
              lazy_remove_wormholes       AS "lazyRemoveWormholes",
              skip_kspace                 AS "skipKspace",
              cross_map_sync              AS "crossMapSync",
              collapse_grace_hours        AS "collapseGraceHours",
              CASE WHEN gate_expire_jumps IS NOT NULL AND gate_expire_hours IS NOT NULL
                   THEN jsonb_build_object('jumps', gate_expire_jumps, 'hours', gate_expire_hours) END AS "gateExpiry",
              sig_max_age_days            AS "sigMaxAgeDays",
              bookmark_format             AS "bookmarkFormat",
              site_bookmark_format        AS "siteBookmarkFormat",
              chain_numbering             AS "chainNumbering",
              theme,
              auto_redraw                 AS "autoRedraw",
              placement_pattern           AS "placementPattern",
              placement_direction         AS "placementDirection",
              share_token              AS "shareToken",
              share_expires_at         AS "shareExpiresAt",
              share_no_expiry          AS "shareNoExpiry",
              share_include_sigs       AS "shareIncludeSigs",
              share_include_bridges    AS "shareIncludeBridges",
              share_include_notes      AS "shareIncludeNotes",
              share_include_structures AS "shareIncludeStructures",
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM maps WHERE id = $1`,
      [mapId],
    ),
    db.query(
      `SELECT ms.id, ms.eve_system_id AS "eveSystemId", ms.name, ms.system_class AS "systemClass",
              ms.effect, ms.statics, ms.region_name AS "regionName", ms.npc_type AS "npcType",
              ms.position_x AS x, ms.position_y AS y,
              ms.status, ms.intel, ms.is_home AS "isHome", ms.locked, ms.keep, ms.notes,
              ms.labels, ms.custom_labels AS "customLabels", ms.locked_sides AS "lockedSides", ms.tag, ms.alias,
              ms.chain_label AS "chainLabel",
              ss.security::float8 AS "security",
              ms.last_activity_at AS "lastActivityAt"
       FROM map_systems ms
       LEFT JOIN solar_systems ss ON ss.id = ms.eve_system_id
       WHERE ms.map_id = $1`,
      [mapId],
    ),
    db.query(
      `SELECT ${CONNECTION_COLS} FROM map_connections WHERE map_id = $1`,
      [mapId],
    ),
    db.query(
      `SELECT id, name, system_ids AS "systemIds", connection_ids AS "connectionIds",
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM map_routes WHERE map_id = $1 ORDER BY sort_order, created_at`,
      [mapId],
    ),
  ]);

  if (!mapRows.rows.length) return null;
  return {
    ...mapRows.rows[0],
    systems: systems.rows.map((s) => ({ ...s, position: { x: s.x, y: s.y } })),
    connections: connections.rows,
    routes: routes.rows,
  };
}

// Confirms a system UUID belongs to the map — guards cross-map IDOR and the
// malformed-uuid 22P02 crash. Pure boolean (no res side effects).
export async function isSystemInMap(systemId: string, mapId: string): Promise<boolean> {
  if (!UUID_RE.test(systemId)) return false;
  const { rowCount } = await db.query(
    `SELECT 1 FROM map_systems WHERE id = $1 AND map_id = $2`,
    [systemId, mapId],
  );
  return !!rowCount;
}

export async function loadSystemSignatures(systemId: string) {
  const { rows } = await db.query(
    // LEFT JOIN, not JOIN: created_by_user_id is nullable by design -- rows
    // predate the column, and it is ON DELETE SET NULL so removing a user does
    // not take their signatures with them. An inner join would silently hide
    // those rows, which is a far worse bug than an unattributed one.
    `SELECT s.id, s.sig_id AS "sigId", s.sig_type AS "sigType", s.name, s.notes,
            s.wh_type AS "whType", s.wh_leads_to AS "whLeadsTo", s.ghost_type AS "ghostType",
            s.mass_status AS "massStatus", s.time_status AS "timeStatus", s.wh_size AS "whSize",
            s.scan_level AS "scanLevel",
            CASE WHEN s.chain_reserved_at > NOW() - interval '${RESERVATION_HOURS} hours'
                 THEN s.chain_label END AS "chainLabel",
            s.created_at AS "createdAt", s.updated_at AS "updatedAt",
            u.character_name AS "createdByName", u.character_id AS "createdByCharId"
       FROM map_signatures s
       LEFT JOIN users u ON u.id = s.created_by_user_id
      WHERE s.system_id = $1 ORDER BY s.created_at`,
    [systemId],
  );
  return rows;
}

export async function loadSystemAnomalies(systemId: string) {
  const { rows } = await db.query(
    `SELECT a.id, a.anom_id AS "anomId", a.anom_type AS "anomType", a.name, a.notes,
            a.created_at AS "createdAt", a.updated_at AS "updatedAt",
            u.character_name AS "createdByName", u.character_id AS "createdByCharId"
       FROM map_anomalies a
       LEFT JOIN users u ON u.id = a.created_by_user_id
      WHERE a.system_id = $1 ORDER BY a.created_at`,
    [systemId],
  );
  return rows;
}

export async function loadSystemStructures(systemId: string) {
  const { rows } = await db.query(
    `SELECT id, name, structure_type AS "structureType", owner_corp AS "ownerCorp",
            eve_id AS "eveId", notes, created_at AS "createdAt", owner_corp_id AS "ownerCorpId"
       FROM map_structures WHERE system_id = $1 ORDER BY created_at`,
    [systemId],
  );
  return rows;
}
