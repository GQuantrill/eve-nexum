export type SystemClass =
  | 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C13'
  | 'HS' | 'LS' | 'NS'
  | 'Thera' | 'Pochven' | 'Drifter'
  | 'unknown';   // placeholder node — an unmapped wormhole destination (no eve id)

export type WormholeEffect =
  | 'none' | 'pulsar' | 'black_hole' | 'cataclysmic_variable'
  | 'magnetar' | 'red_giant' | 'wolf_rayet';

// 'stable' / 'fresh' are the defaults (nothing noted); 'moreThan50' / 'moreThan24h'
// are the same readings checked at the hole, so a '-' can mean "no data".
export type MassStatus = 'stable' | 'moreThan50' | 'destabilized' | 'critical';
export type TimeStatus = 'fresh' | 'moreThan24h' | 'eol' | 'lessThan24h' | 'lessThan4h' | 'lessThan1h' | 'expired';
export type ConnectionSize = 'xl' | 'large' | 'medium' | 'small';
export type SystemStatus = 'unknown' | 'visited' | 'cleared';

/** Built-in intel tag values. User-defined custom intel adds arbitrary
 *  ids (UUIDs) alongside these. */
export type BuiltinIntel = 'friendly' | 'hostile' | 'occupied' | 'empty';

/** Manual intel tag — applied by the user via the system right-click menu.
 *  Drives a soft background tint on the node. Distinct from [[SystemStatus]],
 *  which tracks exploration state. */
export type SystemIntel = BuiltinIntel | string;

/** A user-defined intel option stored in their preferences. The id is a
 *  stable UUID — labels and colours can be edited without orphaning the
 *  systems already tagged with it. */
export interface CustomIntel {
  id:    string;
  label: string;
  color: string;
}

/**
 * A saved connection-flag template: apply it and the connection gets this icon,
 * colour and note in one click, after which the note stays editable.
 *
 * The bounds mirror the ones the connection PATCH enforces (icon <= 64, name
 * <= 200 since it lands in flagNote, colour a plain #rrggbb) -- a preset that
 * breaks them would save fine and then fail every time anyone applied it.
 */
export interface FlagPreset {
  id:    string;
  name:  string;
  icon:  string;
  color: string;
}

/** A user's personal "holes I'm hunting" watchlist. Stored per-user (not per
 *  map) so it follows them everywhere. `marker` picks the icon/colour/cue from
 *  WATCH_MARKERS. */
export type WatchMarkerKind = 'target' | 'honeypot' | 'avoid' | 'friendly' | 'watch';

/** What a watch entry matches against. A discriminated union so one list can
 *  cover specific systems, wormhole types, and general characteristics:
 *   - system:   a system by name / J-code (case-insensitive)
 *   - whType:   a wormhole type code (matches a system's static AND any
 *               connection of that type in the chain)
 *   - class:    a system class — 'C13' is used for "shattered"
 *   - effect:   a system effect (wolf_rayet, pulsar, …)
 *   - frigHole: a frigate-sized wormhole (small connection / frig static) */
export type WatchMatch =
  | { by: 'system';   query: string }
  | { by: 'whType';   code: string }
  | { by: 'class';    cls: SystemClass }
  | { by: 'leadsTo';  cls: SystemClass }
  | { by: 'effect';   effect: WormholeEffect }
  | { by: 'frigHole' };

export interface WatchEntry {
  id:     string;
  match:  WatchMatch;
  /** Extra conditions combined with `match` per `criteriaMode`. The full set
   *  [match, ...criteria] is ANDed (all) or ORed (any) when testing a system /
   *  connection. Absent/empty = a plain single-condition entry. The editor
   *  limits criteria to whType ("contains") and leadsTo ("leads to"). */
  criteria?: WatchMatch[];
  /** How [match, ...criteria] combine. Default 'and'. */
  criteriaMode?: 'and' | 'or';
  note:   string;
  marker: WatchMarkerKind;
  // Optional named list this entry belongs to. Absent = ungrouped (shown at the
  // top, always visible); a value files it under a collapsible group section.
  group?: string;
}

export interface MapSystem {
  id: string;
  eveSystemId: number | null;
  name: string;
  /** Display-only per-map rename. When set, shown in place of `name` in the UI;
   *  `name` still drives all logic (connections, leads-to, matching, ESI). */
  alias?: string | null;
  /** True-security status from the SDE (solar_systems.security). Served with
   *  the map so nodes don't each hit ESI. Null for legacy rows with no eve id. */
  security?: number | null;
  systemClass: SystemClass;
  effect: WormholeEffect;
  statics: string[];          // e.g. ['C247', 'Z971']
  regionName: string | null;
  npcType: string | null;
  position: { x: number; y: number };
  status: SystemStatus;
  /** Optional intel tag (friendly/hostile/occupied/empty). Absent on
   *  shared-link views — intel is private to the owning user's chain. */
  intel?: SystemIntel | null;
  isHome: boolean;
  locked: boolean;
  /** Side dots locked by the user (Shift + double-click): every link on a
   *  locked side stays on it through moves and layout tools. */
  lockedSides?: string[];
  /** Keep: the cleanup actions (Remove orphans / stranded) leave it alone.
   *  Any editor can set it; lighter than locked (it can still be moved). */
  keep?: boolean;
  notes: string;
  /** Applied predefined label ids (subset of a,b,c,1,2,3) — coloured pills
   *  above the node. */
  labels: string[];
  /** Up to 3 custom labels, each 't:<text>' or 'i:<IconName>' (Phosphor). */
  customLabels: string[];
  /** Single-character quick tag (A-Z / 0-9), shown as a badge before the name.
   *  null/undefined = untagged. */
  tag?: string | null;
  /** Chain number ("L+1") when the map numbers its chain: the system's path
   *  from home, e.g. 5162. utils/chainNumber.ts. */
  chainLabel?: string | null;
  lastActivityAt: string; // ISO timestamp, updated when system or its sigs are touched
}

// 'ghost' is a Covert Research Facility — a ghost site. The probe scanner
// reports them as ordinary sites, so they are identified by name on paste.
export type SigType = 'unknown' | 'wormhole' | 'data' | 'relic' | 'combat' | 'gas' | 'ore' | 'ghost';

export interface Signature {
  id: string;
  sigId: string;
  sigType: SigType;
  name: string;
  notes: string;
  whType: string;
  whLeadsTo: string;
  /** Ghost sites only: the tier a scout picked by hand. Blank means "read it
   *  from the site name", which is what a pasted scan gives you. */
  ghostType: string;
  /** Mass/life observed at the hole before it was jumped. Staging only: once a
   *  connection backs this sig the connection owns the state and these clear.
   *  See utils/whState.ts. */
  massStatus: MassStatus | '';
  timeStatus: TimeStatus | '';
  /** The hole's size as read off show-info before jumping it, '' when not
   *  noted. Staging, like mass/life: the connection's size takes over. */
  whSize?: ConnectionSize | '';
  /** A scout's correction to the scanning level, '1'-'5'; '' (or absent)
   *  means the level worked out from the site name. */
  scanLevel?: string;
  /** A chain number reserved on this hole before anyone jumped it (L+1): the
   *  system it leads to takes it when jumped. Null when none, or expired. */
  chainLabel?: string | null;
  createdAt: string;
  updatedAt: string;
  /** Who scanned it. Null for rows created before attribution existed, and for
   *  a user who has since been deleted — the column is ON DELETE SET NULL, so
   *  the signature outlives the account. Treat absence as "nobody knows". */
  createdByName?: string | null;
  createdByCharId?: number | string | null;
}

// Cosmic anomalies are only ever "Combat Site" or "Ore Site" on the probe
// scanner (gas/ladar sites are Cosmic *Signatures*, not anomalies; ice belts
// report as Ore Sites). Ergo no 'gas' here.
export type AnomType = 'unknown' | 'combat' | 'ore' | 'homefront';

export interface Anomaly {
  id: string;
  anomId: string;
  anomType: AnomType;
  name: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
  /** Who scanned it. Null for rows created before attribution existed, and for
   *  a user who has since been deleted — the column is ON DELETE SET NULL, so
   *  the signature outlives the account. Treat absence as "nobody knows". */
  createdByName?: string | null;
  createdByCharId?: number | string | null;
}

export type StructureType =
  | 'unknown'
  | 'astrahus' | 'fortizar' | 'keepstar'
  | 'raitaru' | 'azbel' | 'sotiyo'
  | 'athanor' | 'tatara'
  | 'ansiblex' | 'pharolynx' | 'tenebrex';

export interface Structure {
  id: string;
  name: string;
  structureType: StructureType;
  ownerCorp: string;
  ownerCorpId: number | null; // resolved via ESI on insert; powers standings tint
  eveId: number | null;
  notes: string;
  createdAt: string;
}

export interface NpcStation {
  id: number;
  name: string;
  services: string[];
}

// 'standard' = wormhole (warp to its signature); 'gate' = in-game stargate
// (warp to gate, jump); 'jumpgate' = player Ansiblex jump bridge. 'standard'
// is kept (rather than renamed to 'wormhole') to avoid migrating every stored
// row + call site — it remains the wormhole sentinel.
export type ConnectionType = 'standard' | 'gate' | 'jumpgate' | 'cyno';

export interface MapConnection {
  id: string;
  sourceId: string;
  targetId: string;
  sourceHandle: string | null;
  targetHandle: string | null;
  /** The end is locked to its side (Shift + double-click on the side): layout
   *  tools and moving systems leave it there. */
  sourceHandleLocked?: boolean;
  targetHandleLocked?: boolean;
  type: string | null;
  connectionType: ConnectionType;
  massStatus: MassStatus | null;
  timeStatus: TimeStatus | null;
  size: ConnectionSize;
  massUsed: number; // kg — total mass jumped through this connection
  /** The shared roll plan (utils/rollPlanner.ts), null when nobody is rolling it. */
  rollPlan?: unknown;
  eolAt: string | null; // ISO timestamp when EOL was marked (null = fresh)
  /** Manual wormhole-lifetime override: the estimated ISO timestamp the hole
   *  collapses, driving its time bucket. Null = auto (derived from createdAt +
   *  the wh type's charted max life). Only user edits set this; a non-null value
   *  wins over the auto estimate. See utils/whLifetime.ts. */
  lifetimeExpiresAt?: string | null;
  /** Optional links to the backing wormhole signature at each end: the sig you
   *  warp to in the source system, and the (usually K162) sig in the target.
   *  Powers the per-hop "warp to ABC-123" directions in saved chains. Null when
   *  unlinked or for jumpgate connections. Cleared to null if the sig is
   *  deleted (FK ON DELETE SET NULL). */
  sourceSignatureId: string | null;
  targetSignatureId: string | null;
  /** True once the backing wormhole sig was deleted (hole collapsed). The
   *  connection is kept on the map but quarantined — rendered severed and
   *  excluded from routing — so the chain is still traceable. */
  broken: boolean;
  /** Set when the Thera/Turnur copy drew this hole, so its cleanup can tell
   *  its own connections from hand-drawn ones. Null otherwise. */
  scoutConnectionId?: string | null;
  /** Optional corp/alliance-shared flag: a single Phosphor icon export name
   *  (e.g. 'WarningIcon') shown as a badge on the edge, plus a free-text note
   *  revealed on hover — for intel like "DO NOT ROLL — fleet inbound". A new
   *  icon replaces the old (single flag). Both null = no flag. */
  flagIcon: string | null;
  flagNote: string | null;
  flagBlink: boolean;
  flagColor: string | null;
  createdAt: string;
}

export interface WormholeMap {
  id: string;
  name: string;
  isCorpMap?: boolean;
  /** Alliance-scoped map (visible to the whole alliance). */
  isAllianceMap?: boolean;
  /** How the caller reached this map (server-authoritative, from GET /maps/:id):
   *  'owner' | 'corp_member' | 'alliance_member' | 'shared'. Drives whether the
   *  edit UI is shown — the server still enforces every write. */
  accessKind?: 'owner' | 'corp_member' | 'alliance_member' | 'shared';
  /** For accessKind 'shared' only: did the grant confer edit (true) or view-only
   *  (false)? null/absent otherwise. A view-only share caps editing regardless
   *  of the caller's role. */
  shareCanWrite?: boolean | null;
  locked?: boolean;
  /** Corp maps only: whether this map is opted in as a merge source. */
  allowAsMergeSource?: boolean;
  /** Corp maps only: whether this map is opted in as a merge destination. */
  allowAsMergeDestination?: boolean;
  /** Opt-in: a server-side sweep removes wormhole sigs older than their type's
   *  max lifetime and quarantines (marks broken) any connection they backed. */
  lazyRemoveWormholes?: boolean;
  /** The map's own layout for new systems, overriding each pilot's setting:
   *  '' = each pilot's choice. With placementDirection. */
  placementPattern?: '' | 'clockwise' | 'flower';
  placementDirection?: 'east' | 'south' | 'west' | 'north';
  /** Flower maps only: lay the chain out as a tree after each jump
   *  (utils/redrawMap.ts), in the map's direction. */
  autoRedraw?: boolean;
  /** Corp/alliance maps only: map-level "Don't track K-space" policy. When true,
   *  no one on this map records K-space jumps, overriding each member's personal
   *  nexum.tracking.skipKspace. Only owner/admins can change it. */
  skipKspace?: boolean;
  /** Corp/alliance maps only: opted in to cross-map sync. Sigs/anoms copy to
   *  the same system on the org's other opted-in maps of the same kind. Only
   *  owner/admins can change it. */
  crossMapSync?: boolean;
  /** Lazy-removal maps only: hours an expired connection lingers before the
   *  lifetime sweep severs it and drops its backing sigs. Default 0.5 (30 min). */
  collapseGraceHours?: number;
  /** Gate links whose nearer end is `jumps` or more hops from home expire once
   *  unused for `hours` (the server's sweep). Null/absent = off. */
  gateExpiry?: { jumps: number; hours: number } | null;
  /** Signatures not edited or pasted again for this many days are removed
   *  (the server's sweep). Null/absent = off. */
  sigMaxAgeDays?: number | null;
  /** Per-map bookmark-name format override. When set (non-empty), every user on
   *  this map copies bookmarks in this format; when null/absent, each user falls
   *  back to their own nexum.sig.bookmarkFormat global setting. */
  bookmarkFormat?: string | null;
  /** Per-map override for the relic/data/gas SITE bookmark format, mirroring
   *  bookmarkFormat (which is wormhole-only). Null/absent = each user falls back
   *  to their own nexum.sig.siteBookmarkFormat. */
  siteBookmarkFormat?: string | null;
  /** Number the chain from home ("L+1"): systems get a number on the first
   *  jump in, and hole bookmarks start with it. utils/chainNumber.ts. */
  chainNumbering?: boolean;
  /** The map's own colour theme, seen by everyone on it (utils/themes.ts
   *  setMapTheme). Null/absent = each pilot's own theme. */
  theme?: { name: string; seeds: { primary: string; highlight: string; bg: string; accent: string } } | null;
  /** Present when the map has an active or expired share link. The token
   *  itself is in shareToken; shareExpiresAt is the cutoff. The owner UI
   *  treats an expired token as "no link" — regenerate to share again.
   *  shareIncludeSigs / shareIncludeBridges are the per-link options the
   *  owner picked at generation time and are frozen for that token's life. */
  shareToken?:              string | null;
  shareExpiresAt?:          string | null;
  /** The link was made with "Never": valid until revoked. */
  shareNoExpiry?:           boolean;
  shareIncludeSigs?:        boolean;
  shareIncludeBridges?:     boolean;
  shareIncludeNotes?:       boolean;
  shareIncludeStructures?:  boolean;
  systems: MapSystem[];
  connections: MapConnection[];
  routes: SavedRoute[];
  createdAt: string;
  updatedAt: string;
}

/** A named, user-recorded path through the map's own connections (wormhole or
 *  gate hops). Stored as the explicit step sequence — ordered system ids plus
 *  the connection traversed between each consecutive pair — so it can be shown
 *  step-by-step and have individual hops flagged broken when a connection is
 *  removed or quarantined, without silently re-routing. `connectionIds` has
 *  length `systemIds.length - 1`. */
export interface SavedRoute {
  id: string;
  name: string;
  systemIds: string[];
  connectionIds: string[];
  createdAt: string;
  updatedAt: string;
}
