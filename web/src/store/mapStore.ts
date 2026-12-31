import { create } from 'zustand';
import type { SpaceView } from '../utils/spaceView';
import type { ShipView } from '../utils/chainReach';
import { loadMapSidebarWidth } from '../utils/mapSidebarWidth';
import { shareRecord } from '../utils/shareRecord';
import { readUserSetting, writeUserSetting } from '../hooks/useUserSetting';
import { v4 as uuid } from 'uuid';
import { api } from '../api/client';
import { inferredSize } from '../utils/wormholeSize';
import { wormholeTypesSnapshot } from '../hooks/useWormholeTypes';
import { enqueue, isPermanentRejection } from './pendingQueue';
import { readPlan, nextSave } from '../utils/rollPlanner';
import { toast } from '../utils/toastStore';
import type { WormholeMap, MapSystem, MapConnection, SavedRoute, SystemClass, WormholeEffect } from '../types';
import type { WhSig, UndivedHole } from '../utils/undivedWormholes';
import { routeHandles, sideLocksOf } from '../components/map/edgeUtils';
import { flowerDirection } from '../utils/placement';
import { isProtectedGate } from '../utils/gateProtection';
import { collapseScoutFor, restoreScoutFor, type GoneLink } from '../utils/scoutCollapse';
import { scoutConnectionsNow, setScoutExpired } from '../hooks/useScoutConnections';

// A mapped Thera/Turnur link that goes also takes EVE Scout's copy of the same
// hole out of routes (utils/scoutCollapse.ts).
const scoutDeps = { list: scoutConnectionsNow, setExpired: setScoutExpired };
function goneLinks(conns: MapConnection[], systems: MapSystem[]): GoneLink[] {
  const eve = new Map(systems.map((s) => [s.id, s.eveSystemId] as const));
  return conns.map((c) => ({ connId: c.id, a: eve.get(c.sourceId) ?? null, b: eve.get(c.targetId) ?? null }));
}
// The i18next singleton (configured by ../i18n at app start). Imported bare so
// the store doesn't pull in the React bindings.
import i18n from 'i18next';

// Another of the account's characters chosen as the route/centre origin.
export interface RouteOriginOverride {
  charId:        number;          // users.id of the reference character
  characterName: string;
  eveSystemId:   number;          // the system to route from / centre on
  systemName:    string;
  systemClass:   string | null;   // for the k-space gate in useRouteOrigin
}

/** A mapped system picked with "Route from here": route panes count jumps from
 *  it, whoever is where. Wins over every character origin until cleared. */
export interface RouteFromSystem {
  eveSystemId: number;
  systemName:  string;
  systemClass: string | null;
}

// Debounce position saves — fires max once per 500 ms per system
const moveTimers = new Map<string, ReturnType<typeof setTimeout>>();

// Per-connection promises that resolve with the server's authoritative
// gate/standard classification once the create POST returns. Lets the jump
// confirm await the real type instead of racing the optimistic 'standard'
// default. Resolves 'unknown' if the POST failed (offline) so callers can be
// conservative. Self-cleans after settling.
const connClassPromises = new Map<string, Promise<string>>();
export function awaitConnectionType(id: string): Promise<string> | null {
  return connClassPromises.get(id) ?? null;
}

// Per-system promises that settle once the create POST for a newly-added system
// has returned. A jump adds the arrival system and its connection (and opens the
// system panel) in the same tick — all fire-and-forget POSTs/GETs that would
// otherwise race the system INSERT: the connection FK-violates (server 409) and
// the panes 404. Dependents await this so nothing hits the server before the
// system row exists. Resolves (never rejects) so awaiters can't hang; absent
// once settled, so lookups for an already-created system return null and proceed
// immediately.
const systemCreatePromises = new Map<string, Promise<void>>();
export function awaitSystemCreate(id: string): Promise<void> | null {
  return systemCreatePromises.get(id) ?? null;
}
// Per-node measured dimensions, kept out of reactive state so individual
// ResizeObserver fires don't trigger re-renders across the whole map.
// `countHeight` is false for systems with statics — those WH systems can
// be 6× taller than a K-space node and would otherwise force every node
// to that height in uniform mode. The width max still considers them so
// long J-codes / station names participate as expected.
const nodeSizes = new Map<string, { w: number; h: number; countHeight: boolean }>();
// Snap-grid size — must match MapCanvas's snapGrid. Uniform node dimensions are
// rounded UP to whole grid squares so that, with the top-left snapped to the
// grid, the bottom-right edge lands on a grid line too (nodes tile cleanly and
// don't finish part-way through a square). Border-box is global, so a min-width
// of N renders an N-px outer box.
const GRID = 20;
const snapUpToGrid = (n: number) => (n > 0 ? Math.ceil(n / GRID) * GRID : 0);
const roundToGrid  = (n: number) => Math.round(n / GRID) * GRID;
const PLACEMENT_GAP = 4 * GRID; // keep in sync with useLocationTracking

// One-shot post-measure placement fixes. A node auto-placed *above* or *left*
// of its source can overlap it once it renders taller/wider than the placement
// cell knew at the time (a brand-new max not yet measured — e.g. the first
// statics-heavy WH node). Keyed by node id and consumed on first measure in
// reportNodeSize, which nudges it back to the 3-square gap using its real size.
const placementFixes = new Map<string, { sourceId: string; fixY: boolean; fixX: boolean }>();
export function registerPlacementFix(nodeId: string, sourceId: string, fixY: boolean, fixX: boolean): void {
  placementFixes.set(nodeId, { sourceId, fixY, fixX });
}

// Largest *full* node footprint seen so far (width and height, ungated by
// countHeight), snapped up to the grid. This is the auto-placement cell: unlike
// the uniform-size max — which excludes tall static nodes from the height so it
// doesn't force every node tall — placement needs a cell big enough for ANY
// node, so cells tile with consistent 3-square gutters and nothing overflows
// into its neighbour. Returns {0,0} until at least one node has reported a size.
/** Every system's signature + anomaly revision added up: ticks whenever a
 *  change arrives anywhere on the map, so the signature index knows to re-pull
 *  and anything reading it can tell whether it's caught up. */
export function sigRevTotal(s: { sigRev: Record<string, number>; anomRev: Record<string, number> }): number {
  let n = 0;
  for (const k in s.sigRev) n += s.sigRev[k];
  for (const k in s.anomRev) n += s.anomRev[k];
  return n;
}

export function getPlacementCell(): { w: number; h: number } {
  let w = 0, h = 0;
  for (const s of nodeSizes.values()) {
    if (s.w > w) w = s.w;
    if (s.h > h) h = s.h;
  }
  return { w: snapUpToGrid(w), h: snapUpToGrid(h) };
}

function recomputeUniformMax(): { w: number; h: number } {
  let w = 0, h = 0, hAll = 0;
  let anyHeightEligible = false;
  for (const s of nodeSizes.values()) {
    if (s.w > w) w = s.w;
    if (s.h > hAll) hAll = s.h;
    if (s.countHeight) {
      anyHeightEligible = true;
      if (s.h > h) h = s.h;
    }
  }
  // Fall back to the global max if every node has statics — without this
  // the height would lock at 0 and the inline minHeight would never apply.
  return { w: snapUpToGrid(w), h: snapUpToGrid(anyHeightEligible ? h : hAll) };
}

// Coalesce the uniform-max recompute. On map load all N nodes report their size
// in the same frame; recomputing (an O(N) scan) + writing the store per report
// was O(N^2) and re-rendered every node up to N times as the max ratcheted.
// Instead each report just schedules one recompute per frame that reads the
// final nodeSizes and writes the store at most once.
let uniformRaf: ReturnType<typeof requestAnimationFrame> | null = null;
function scheduleUniformRecompute(): void {
  if (uniformRaf !== null) return;
  const run = () => {
    uniformRaf = null;
    const { w, h } = recomputeUniformMax();
    const st = useMapStore.getState();
    if (st.uniformWidth !== w || st.uniformHeight !== h) {
      useMapStore.setState({ uniformWidth: w, uniformHeight: h });
    }
  };
  // requestAnimationFrame is absent under SSR/tests — fall back to running now.
  if (typeof requestAnimationFrame === 'undefined') { run(); return; }
  uniformRaf = requestAnimationFrame(run);
}
// Debounce map name saves — keyed by mapId so two tabs renaming two different
// maps don't clobber each other through a shared timer slot.
const nameTimers = new Map<string, ReturnType<typeof setTimeout>>();

// System deletes run at most 3 at a time. Each one locks the map's row on the
// server for its transaction, so removing a big selection at once held every
// database connection and stalled everyone else's requests behind it.
const DELETE_CONCURRENCY = 3;
let deletesRunning = 0;
const deleteQueue: Array<() => void> = [];
function gatedDelete<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      deletesRunning++;
      run().then(resolve, reject).finally(() => {
        deletesRunning--;
        deleteQueue.shift()?.();
      });
    };
    if (deletesRunning < DELETE_CONCURRENCY) start(); else deleteQueue.push(start);
  });
}

// Moves are gathered per map and sent together half a second after the last
// one, a few hundred per request (POST /positions): a redraw of a big map used
// to send one PATCH per system, ran into the rate limit and lost the rest.
const pendingMoves = new Map<string, Map<string, { x: number; y: number }>>();
const MOVES_PER_REQUEST = 500;

function syncMove(mapId: string, systemId: string, position: { x: number; y: number }) {
  let moves = pendingMoves.get(mapId);
  if (!moves) { moves = new Map(); pendingMoves.set(mapId, moves); }
  moves.set(systemId, position);
  clearTimeout(moveTimers.get(mapId));
  moveTimers.set(mapId, setTimeout(() => flushMoves(mapId), 500));
}

function flushMoves(mapId: string) {
  clearTimeout(moveTimers.get(mapId));
  moveTimers.delete(mapId);
  const batch = pendingMoves.get(mapId);
  pendingMoves.delete(mapId);
  if (!batch?.size) return;
  const all = [...batch].map(([id, p]) => ({ id, x: p.x, y: p.y }));
  for (let i = 0; i < all.length; i += MOVES_PER_REQUEST) {
    api(`/api/maps/${mapId}/positions`, {
      method: 'POST',
      body: JSON.stringify({ positions: all.slice(i, i + MOVES_PER_REQUEST) }),
    }).catch(console.error);
  }
}

// Placeholder used before any map is loaded. `id: ''` is the unloaded
// sentinel — guards everywhere check `!map.id` / `!activeMapId` before
// writing. Switching to `null` would cascade type changes through every
// consumer of WormholeMap, so we keep the empty string and centralise the
// check here.
const emptyMap = (): WormholeMap => ({
  id: '', name: '', systems: [], connections: [], routes: [],
  createdAt: '', updatedAt: '',
});

export interface MapListItem {
  id: string;
  name: string;
  isCorpMap: boolean;
  /** Alliance-scoped map (visible to the whole alliance). */
  isAllianceMap?: boolean;
  /** True when this map isn't owned by the caller and isn't a corp/alliance map
   *  they belong to — i.e. it reached their list via an explicit map_shares grant. */
  sharedWithMe?: boolean;
  /** True when the caller has a CHARACTER-scoped share grant they can self-remove
   *  ("leave the share"). False for corp/alliance grants (org-owned — admin only). */
  canLeaveShare?: boolean;
  /** This account has taken an org-shared map off its own list. The map stays
   *  in the payload so the switcher can offer a way back. */
  hiddenByMe?: boolean;
  locked: boolean;
  /** Owning character's name — shown in the merge picker to disambiguate maps. */
  ownerName?: string | null;
  /** Corp maps only: opted in as a merge *source* by a full/admin member. */
  allowAsMergeSource?: boolean;
  /** Corp maps only: opted in as a merge *destination* by a full/admin member. */
  allowAsMergeDestination?: boolean;
  /** The map's colour theme: a swatch beside its name in the switcher. */
  theme?: { name: string; seeds: { primary: string; highlight: string; bg: string; accent: string } } | null;
  createdAt: string;
  updatedAt: string;
}

export type UndoCommand =
  | { type: 'add_system';       systemId: string }
  | { type: 'remove_system';    system: MapSystem; connections: MapConnection[] }
  | { type: 'move_system';      systemId: string; prevPosition: { x: number; y: number } }
  | { type: 'update_system';    systemId: string; prev: Partial<MapSystem> }
  | { type: 'add_connection';   connectionId: string }
  | { type: 'remove_connection'; connection: MapConnection }
  | { type: 'update_connection'; connectionId: string; prev: Partial<MapConnection> }
  | { type: 'batch';            commands: UndoCommand[] }
  // Undo for something outside the map itself (a signature paste): it brings
  // its own way back.
  | { type: 'run';              run: () => Promise<void> };

const MAX_UNDO = 50;

/** The map sidebar's width as a CSS variable too, so what sits clear of it on
 *  the map (minimap, advert) follows a resize drag without the whole map
 *  re-rendering on every move. */
function setSidebarWidthVar(w: number): number {
  if (typeof document !== 'undefined') document.documentElement.style.setProperty('--map-sidebar-w', `${w}px`);
  return w;
}

// Per-system scanned content for the content filter. sigTypes/anomTypes are the
// distinct type strings present; names are all sig + anomaly site names,
// lowercased for substring search.
export interface SystemContent {
  sigTypes:  string[];
  anomTypes: string[];
  names:     string[];
}

export interface ContentFilter {
  sigTypes:  string[];
  anomTypes: string[];
  nameQuery: string;
  undivedWh: boolean; // spotlight systems with a scanned-but-not-dived wormhole
  missingStatics: boolean; // spotlight systems with a static nobody has found (utils/missingStatics.ts)
}

interface MapStore {
  // Maps list
  maps: MapListItem[];
  maxMaps: number;
  /** Deployment offers extra personal maps for an ISK donation. */
  iskMapsEnabled: boolean;
  maxCorpMaps: number;
  corpMapCount: number;
  maxAllianceMaps: number;
  allianceMapCount: number;
  activeMapId: string | null;

  // Current map
  map: WormholeMap;
  selectedSystemId: string | null;
  // True when the current selection came from a tracked jump (vs a user click).
  // Lets the map gate "re-centre on jump" without affecting click-to-centre.
  selectViaJump: boolean;
  selectedConnectionId: string | null;
  currentSystemId: string | null;
  snapToGrid: boolean;
  compactMode: boolean;
  /** Docked panel beside the map (column layout) rather than beneath it. */
  panelSideBySide: boolean;
  setPanelSideBySide: (v: boolean) => void;
  // Map settings dialog. The button sits in the toolbar with the rest of the
  // pilot's controls, while the dialog itself is rendered by MapSidebar (where
  // the settings it edits live), so the open state is shared here rather than
  // hoisting a 100-line dialog out of the component that owns it. Ephemeral —
  // never persisted.
  mapSettingsOpen: boolean;
  setMapSettingsOpen: (v: boolean) => void;
  // New layout (settings/layout.ts): the category Settings opens at (a gear
  // next to a panel opens its own), and the open map's Map settings window.
  settingsCategory: string | null;
  /** What the search box starts with (Cmd/Ctrl+K opens a setting this way). */
  settingsQuery: string;
  openSettingsAt: (category: string | null, query?: string) => void;
  mapConfigOpen: boolean;
  mapConfigCategory: string | null;
  mapConfigQuery: string;
  setMapConfigOpen: (v: boolean) => void;
  openMapConfigAt: (category: string | null, query?: string) => void;
  // "Connect to system" staging: the system a connection is being drawn FROM
  // via the context menu, waiting for its target to be clicked. Dragging
  // between handles is unaffected — this is the pick-two-systems alternative.
  // Ephemeral; never persisted.
  connectSourceId: string | null;
  setConnectSource: (id: string | null) => void;
  showMinimap: boolean;
  uniformSize: boolean;
  showStatics: boolean;
  connectionThickness: 'thin' | 'standard' | 'thick' | 'extra';
  routeMode: 'shortest' | 'secure' | 'safer';
  uiZoom: number;
  trackJumps: boolean;
  // Largest natural node dimensions seen so far — used as the min-width /
  // min-height for every node when uniformSize is on. Each SystemNode
  // reports its rendered size via reportNodeSize; the store keeps a Map
  // keyed by node id and recomputes the max on every update.
  uniformWidth:  number;
  uniformHeight: number;
  reportNodeSize: (id: string, width: number, height: number, countHeight: boolean) => void;
  forgetNodeSize: (id: string) => void;
  resetUniformSizes: () => void;
  easyConnect: boolean;
  mapOptionsOpen: boolean;
  edgeStyle: 'bezier' | 'straight' | 'smoothstep';
  autoLayoutPending: boolean;
  requestAutoLayout: () => void;
  clearAutoLayoutPending: () => void;
  // Signals the canvas to fit/centre the whole map in view (e.g. after a
  // region seed). Mirrors the autoLayout flag pattern.
  fitViewPending: boolean;
  requestFitView: () => void;
  clearFitView: () => void;

  // EVE system id the map should centre/zoom on (e.g. clicking the pilot's
  // location in the toolbar). MapCanvas consumes + clears it. null = no request.
  centerRequestEveId: number | null;
  requestCenterOnEveSystem: (eveSystemId: number) => void;
  // Map node id to centre/zoom on (e.g. the watchlist "show on map" button).
  // Distinct from the eve-id request so it works for custom systems too.
  centerRequestNodeId: string | null;
  requestCenterOnNode: (nodeId: string) => void;
  /** The connection key (MapKey) is open: the zoom controls' ? button and the
   *  sidebar's Map key section both toggle it. */
  mapKeyOpen: boolean;
  setMapKeyOpen: (open: boolean | ((o: boolean) => boolean)) => void;
  /** A spot on the map, in map coordinates, to centre on (a map note). */
  centerRequestPoint: { x: number; y: number } | null;
  requestCenterOnPoint: (p: { x: number; y: number }) => void;
  clearCenterRequest: () => void;

  // Transient "highlight this saved chain on the map" — set while a chain row
  // is hovered in the sidebar; the canvas dims every system/connection that
  // isn't part of the route. null = nothing highlighted.
  routeHighlight: { systemIds: string[]; connectionIds: string[] } | null;
  setRouteHighlight: (v: { systemIds: string[]; connectionIds: string[] } | null) => void;
  // A highlight that stays until turned off (the Route Planner's "Highlight
  // on map"). The hover highlight above wins while it's set.
  pinnedRouteHighlight: { systemIds: string[]; connectionIds: string[] } | null;
  setPinnedRouteHighlight: (v: { systemIds: string[]; connectionIds: string[] } | null) => void;

  // Route/centre origin override: point jump calcs + centring at another of
  // the account's characters (e.g. a scout on the chain exit) instead of the
  // active character. null = use the active character's live location.
  routeOrigin: RouteOriginOverride | null;
  setRouteOrigin: (o: RouteOriginOverride | null) => void;
  routeFromSystem: RouteFromSystem | null;
  setRouteFromSystem: (o: RouteFromSystem | null) => void;

  // Undo
  undoStack: UndoCommand[];
  pushUndo: (cmd: UndoCommand) => void;
  undo: () => Promise<void>;
  /** Undo one step taken off the stack by its owner (a sig paste carrying
   *  the link changes it led to). */
  applyUndoCommand: (cmd: UndoCommand) => Promise<void>;

  panelOrder: string[];
  applyPreferences: (prefs: { compactMode: boolean; snapToGrid: boolean; showMinimap: boolean; uniformSize: boolean; showStatics: boolean; easyConnect: boolean; connectionThickness: string; routeMode: string; uiZoom: number; panelOrder: string[] }) => void;
  setPanelOrder: (order: string[]) => void;
  setShowMinimap: (v: boolean) => void;
  setUniformSize: (v: boolean) => void;
  setShowStatics: (v: boolean) => void;
  setConnectionThickness: (v: 'thin' | 'standard' | 'thick' | 'extra') => void;
  setRouteMode: (v: 'shortest' | 'secure' | 'safer') => void;
  setUiZoom: (v: number) => void;
  setTrackJumps: (v: boolean) => void;
  setEasyConnect: (v: boolean) => void;
  setMapOptionsOpen: (v: boolean) => void;
  setEdgeStyle: (v: MapStore['edgeStyle']) => void;
  setCurrentSystem: (id: string | null) => void;

  // Maps management
  loadMaps: () => Promise<void>;
  switchMap: (id: string) => Promise<void>;
  createMap: (name?: string, isCorpMap?: boolean, isAllianceMap?: boolean, skipKspace?: boolean) => Promise<void>;
  createFromRegion: (regionId: number, name: string, isCorpMap: boolean, isAllianceMap?: boolean, skipKspace?: boolean) => Promise<void>;
  deleteMap: (id: string) => Promise<void>;
  leaveShare: (id: string) => Promise<void>;
  restoreShare: (id: string) => Promise<void>;

  // Map metadata
  setMapName: (name: string) => void;
  setSnapToGrid: (v: boolean) => void;
  setCompactMode: (v: boolean) => void;

  // Systems
  addSystem: (
    name: string,
    systemClass: SystemClass,
    position: { x: number; y: number },
    opts?: { eveSystemId?: number | null; effect?: WormholeEffect; statics?: string[]; regionName?: string | null; npcType?: string | null },
  ) => string;
  updateSystem: (id: string, updates: Partial<Omit<MapSystem, 'id'>>, opts?: { skipUndo?: boolean }) => void;
  /** `farSigs`: what happens to the signatures in other systems that led here.
   *  'clear' (default) blanks where they lead; 'delete' removes them. */
  removeSystem: (id: string, opts?: { farSigs?: 'clear' | 'delete'; alsoRemoving?: string[] }) => void;
  /** Remove several at once; signatures between them go with their own system. */
  removeSystems: (ids: string[], farSigs?: 'clear' | 'delete') => void;
  lockSystem: (id: string) => void;
  moveSystem: (id: string, position: { x: number; y: number }, opts?: { skipUndo?: boolean }) => void;

  // Connections
  /** `init` seeds fields on the new connection. They go into the create POST
   *  itself: the POST is deferred until both endpoints exist, so a follow-up
   *  updateConnection can reach the server first and be dropped. */
  addConnection: (sourceId: string, targetId: string, sourceHandle?: string | null, targetHandle?: string | null, init?: Partial<Omit<MapConnection, 'id' | 'sourceId' | 'targetId'>>) => string;
  updateConnection: (id: string, updates: Partial<Omit<MapConnection, 'id'>>) => void;
  removeConnection: (id: string) => void;
  // Re-route every connection's handles to the nearest sides given current
  // node positions. Used by the sidebar button and after a region seed.
  optimizeConnections: () => void;

  // Saved chains (map-scoped, named recorded paths). addRoute returns the new
  // id, or null if the path is too short to save.
  addRoute: (name: string, systemIds: string[], connectionIds: string[]) => string | null;
  renameRoute: (id: string, name: string) => void;
  removeRoute: (id: string) => void;
  reorderRoutes: (orderedIds: string[]) => void;

  // Selection
  selectSystem: (id: string | null, opts?: { fromJump?: boolean }) => void;
  selectConnection: (id: string | null) => void;

  // Per-system revision counters bumped when a remote client changes that
  // system's signatures/structures. The open pane watches its system's value
  // and re-fetches when it ticks (sigs/structures live in pane state, not here).
  sigRev: Record<string, number>;
  /** Mark a system's signatures as changed by THIS client, so an open pane
   *  re-fetches. The SSE path deliberately skips the originating client to
   *  avoid an echo, which leaves a write made outside the pane (copying the
   *  Thera/Turnur exits in) invisible until the system is re-selected. */
  bumpSigRev: (systemId: string) => void;
  structRev: Record<string, number>;
  anomRev: Record<string, number>;
  /** D-scans pinned per EVE system id (scans pin by EVE id, not map node), so
   *  a system panel's list re-reads when someone pins another. */
  dscanRev: Record<number, number>;
  bumpDscanRev: (eveSystemId: number) => void;

  // Map-wide index of scanned wormhole-signature types per system (uppercased
  // wh_type codes), so the watchlist can match a scanned sig anywhere in the
  // chain — not just connections/statics. Loaded in bulk on map switch and
  // kept fresh by the open sig pane + remote sig.changed events.
  sigTypesBySystem: Record<string, string[]>;
  // The map the signature index above was last loaded for — null until the
  // first successful load after a map switch. Alerts that match on signatures
  // wait for this, so a slow load doesn't make the whole chain look new.
  sigIndexMapId: string | null;
  setSigIndexMapId: (id: string | null) => void;
  /** The signature revision (sigRevTotal) the index above was loaded at.
   *  Behind the live total means a change has arrived that the index hasn't
   *  caught up with yet. */
  sigIndexRev: number | null;
  setSigIndexRev: (rev: number | null) => void;
  // Scan progress per system: how many of its signatures have been identified
  // (any type other than 'unknown') out of the total. Drives the "% scanned"
  // badge on the node, which is how an unscanned sig appearing in your home
  // system announces itself without opening the pane.
  scanBySystem: Record<string, { total: number; scanned: number }>;
  setScanBulk: (next: Record<string, { total: number; scanned: number }>) => void;
  // Single-system update, pushed by the open signature pane. The bulk loader
  // only re-runs on sigRev, which the user's OWN edits deliberately don't bump,
  // so without this the badge would ignore every paste, add, edit and delete
  // until something remote happened or the map was reloaded.
  setSystemScan: (systemId: string, value: { total: number; scanned: number }) => void;
  /** Newest signature / anomaly update per system, ms (utils/scanAge.ts). */
  lastScanBySystem: Record<string, number>;
  setLastScanBulk: (next: Record<string, number>) => void;
  markScanned: (systemId: string) => void;
  /** Scan age view (Content filter): session only. */
  scanAgeView: boolean;
  setScanAgeView: (on: boolean) => void;
  setSigTypesBulk: (next: Record<string, string[]>) => void;
  setSystemSigTypes: (systemId: string, types: string[]) => void;

  // Map-wide index of scanned wormhole SIGNATURES per system ({id, sigId,
  // whType, leadsTo}) — richer than sigTypesBySystem, so undived holes can be
  // derived. Loaded in bulk on map switch, kept fresh by the open sig pane +
  // remote sig.changed events.
  whSigsBySystem: Record<string, WhSig[]>;
  setWhSigsBulk: (next: Record<string, WhSig[]>) => void;
  setSystemWhSigs: (systemId: string, sigs: WhSig[]) => void;

  // Derived index: the destination classes each system's wormholes lead to —
  // from its statics, scanned wormhole sigs, and live connections. Rebuilt by
  // useLeadsToIndex; powers the watchlist "leads to" match.
  leadsToClassesBySystem: Record<string, SystemClass[]>;
  setLeadsToClasses: (next: Record<string, SystemClass[]>) => void;

  // Derived index: undived (scanned-but-not-dived) wormholes per system. Rebuilt
  // from whSigsBySystem + connections by useUndivedWormholeIndex. Powers the
  // under-node pills and the content filter's "undived wormhole" state.
  undivedWhBySystem: Record<string, UndivedHole[]>;
  setUndivedWhBulk: (next: Record<string, UndivedHole[]>) => void;

  // Map-wide content index per system for the content filter: the set of
  // signature types and anomaly types present, plus all site names (lowercased
  // for substring search). Loaded alongside the sig-type index.
  contentBySystem: Record<string, SystemContent>;
  setContentBulk: (next: Record<string, SystemContent>) => void;

  // Transient (not persisted) content filter. A system "matches" if it has any
  // selected sig/anom type or a name containing the query; non-matching nodes
  // fade. Empty on all three = filter off.
  contentFilter: ContentFilter;
  setContentFilter: (next: Partial<ContentFilter>) => void;
  clearContentFilter: () => void;
  /** Transient view: everything, or J-space / K-space alone (the rest fades). */
  spaceView: SpaceView;
  setSpaceView: (v: SpaceView) => void;
  /** Transient view: links a hull can't use fade, and what it can't reach
   *  from where you are (utils/chainReach.ts). */
  shipView: ShipView;
  setShipView: (v: ShipView) => void;
  /** Collapse forecast (hooks/useMapReach.ts): hours ahead, 0 = off. */
  collapseHours: number;
  /** The forecast's "now", to the minute: set with it, ticked by MapCanvas. */
  collapseNow: number;
  setCollapseHours: (h: number) => void;
  tickCollapseNow: () => void;
  /** The right-hand map sidebar's width (hooks/useMapSidebarWidth.ts), so the
   *  minimap and advert can move aside by as much. */
  mapSidebarWidth: number;
  setMapSidebarWidth: (w: number) => void;
  /** The fleet transit check (FleetTransitModal): open, and the system it was
   *  opened for (right-click "Can our fleet get here?"), if any. */
  fleetTransit: { to: string | null } | null;
  openFleetTransit: (to?: string | null) => void;
  closeFleetTransit: () => void;

  // Realtime: apply an edit pushed from another client (no persist, no undo).
  applyRemote: (event: RemoteEvent) => void;
}

// Events pushed over the live map stream. Mirror the server's publishToMap
// payloads in server/src/routes/maps.ts.
export type RemoteEvent =
  | { type: 'system.add';        system: MapSystem }
  | { type: 'system.update';     id: string; updates: Partial<MapSystem> }
  | { type: 'system.remove';     id: string }
  | { type: 'connection.add';    connection: MapConnection }
  | { type: 'connection.update'; id: string; updates: Partial<MapConnection> }
  | { type: 'connection.remove'; id: string }
  | { type: 'route.add';         route: SavedRoute }
  | { type: 'route.update';      id: string; updates: Partial<SavedRoute> }
  | { type: 'route.remove';      id: string }
  | { type: 'route.reorder';     orderedIds: string[] }
  | { type: 'map.meta';          name?: string; locked?: boolean; allowAsMergeSource?: boolean; allowAsMergeDestination?: boolean; skipKspace?: boolean; crossMapSync?: boolean; lazyRemoveWormholes?: boolean; collapseGraceHours?: number; gateExpiry?: { jumps: number; hours: number } | null; sigMaxAgeDays?: number | null; bookmarkFormat?: string | null; siteBookmarkFormat?: string | null; chainNumbering?: boolean; theme?: { name: string; seeds: { primary: string; highlight: string; bg: string; accent: string } } | null; autoRedraw?: boolean; placementPattern?: '' | 'clockwise' | 'flower'; placementDirection?: 'east' | 'south' | 'west' | 'north' }
  | { type: 'map.resync' }
  | { type: 'sig.changed';       systemId: string }
  | { type: 'structure.changed'; systemId: string }
  | { type: 'anom.changed';      systemId: string }
  | { type: 'dscan.changed';     eveSystemId: number };

// Cross-tab sync for the /auth/preferences-backed UI prefs (compact mode, snap,
// minimap, uniform size, statics, connection thickness, route mode, ui zoom,
// easy-connect, panel order). These live in this store, not localStorage, so the
// useUserSetting storage-event sync doesn't reach them. `savePref` persists to
// the server AND broadcasts the change to sibling tabs; the listener installed
// just after the store applies an incoming change to the store WITHOUT
// re-persisting or re-broadcasting (so no echo/loop).
const prefsChannel: BroadcastChannel | null =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('nexum-prefs') : null;

function savePref(patch: Record<string, unknown>): void {
  api('/auth/preferences', { method: 'PATCH', body: JSON.stringify(patch) }).catch(console.error);
  prefsChannel?.postMessage(patch);
}

// Roll plan saves to one connection go one at a time, in order: each counts on
// from the one before (utils/rollPlanner nextSave), so two sent together could
// otherwise arrive swapped and the second be refused.
const rollSaves = new Map<string, Promise<unknown>>();
function inOrder<T>(connId: string, send: () => Promise<T>): Promise<T> {
  const p = (rollSaves.get(connId) ?? Promise.resolve()).catch(() => {}).then(send);
  rollSaves.set(connId, p);
  const done = () => { if (rollSaves.get(connId) === p) rollSaves.delete(connId); };
  p.then(done, done);
  return p;
}

type RollCurrent = Pick<MapConnection, 'rollPlan' | 'massUsed' | 'massStatus' | 'broken'>;
/** The connection as it is on the server, when a roll plan save was refused. */
function rollConflict(err: unknown): RollCurrent | null {
  const e = err as { status?: unknown; body?: { current?: unknown } } | null;
  const cur = e?.status === 409 ? e.body?.current : undefined;
  return cur && typeof cur === 'object' ? cur as RollCurrent : null;
}

export const useMapStore = create<MapStore>()((set, get) => {

  // Someone else saved the roll plan first, so this save was refused: show
  // the connection as it really is now, and say so.
  function applyRollConflict(connId: string, cur: RollCurrent): void {
    set((s) => ({
      map: { ...s.map, connections: s.map.connections.map((c) => (c.id === connId ? {
        ...c, rollPlan: cur.rollPlan, massUsed: cur.massUsed, massStatus: cur.massStatus, broken: cur.broken,
      } : c)) },
    }));
    toast.show(i18n.t('rollPlan.saveConflict'), { kind: 'error', ttlMs: 7000, dedupeKey: `roll-conflict:${connId}` });
  }

  async function applyUndo(cmd: UndoCommand): Promise<void> {
    const { activeMapId } = get();
    if (!activeMapId) return;

    switch (cmd.type) {
      case 'add_system': {
        set((s) => ({
          selectedSystemId: s.selectedSystemId === cmd.systemId ? null : s.selectedSystemId,
          map: {
            ...s.map,
            systems: s.map.systems.filter((sys) => sys.id !== cmd.systemId),
            connections: s.map.connections.filter(
              (c) => c.sourceId !== cmd.systemId && c.targetId !== cmd.systemId,
            ),
          },
        }));
        await api(`/api/maps/${activeMapId}/systems/${cmd.systemId}`, { method: 'DELETE' }).catch(console.error);
        break;
      }

      case 'remove_system': {
        void restoreScoutFor(cmd.connections.map((c) => c.id), scoutDeps);
        set((s) => {
          const restoredIds = new Set([...s.map.systems.map((sys) => sys.id), cmd.system.id]);
          const validConns = cmd.connections.filter(
            (c) =>
              restoredIds.has(c.sourceId) &&
              restoredIds.has(c.targetId) &&
              !s.map.connections.some((e) => e.id === c.id),
          );
          return {
            map: {
              ...s.map,
              systems: [...s.map.systems, cmd.system],
              connections: [...s.map.connections, ...validConns],
            },
          };
        });
        // The server kept a copy of the system and everything its delete took
        // (signatures, anomalies, structures, connections, jump logs): put that
        // back. Its answer replaces the optimistic copy above, and may land in
        // a different id when someone re-added the system meanwhile.
        const restored = await api<{ systemId: string; system: MapSystem | null; connections: MapConnection[] }>(
          `/api/maps/${activeMapId}/systems/${cmd.system.id}/restore`, { method: 'POST' },
        ).catch(() => null);
        if (restored?.system) {
          const sys = restored.system;
          const dropConn = new Set([...cmd.connections.map((c) => c.id), ...restored.connections.map((c) => c.id)]);
          set((s) => ({
            selectedSystemId: s.selectedSystemId === cmd.system.id ? sys.id : s.selectedSystemId,
            map: {
              ...s.map,
              systems: [...s.map.systems.filter((x) => x.id !== cmd.system.id && x.id !== sys.id), sys],
              connections: [...s.map.connections.filter((c) => !dropConn.has(c.id)), ...restored.connections],
            },
          }));
          break;
        }
        // Nothing kept (over an hour ago, or an older server): re-create the
        // system and its connections as they were drawn.
        // System has to land first so connection FKs resolve; the connections
        // themselves are independent and can race in parallel.
        await api(`/api/maps/${activeMapId}/systems`, {
          method: 'POST',
          body: JSON.stringify({ ...cmd.system }),
        }).catch(console.error);
        await Promise.all(cmd.connections.map((conn) =>
          api(`/api/maps/${activeMapId}/connections`, {
            method: 'POST',
            body: JSON.stringify({ ...conn }),
          }).catch(console.error),
        ));
        break;
      }

      case 'move_system': {
        set((s) => ({
          map: {
            ...s.map,
            systems: s.map.systems.map((sys) =>
              sys.id === cmd.systemId ? { ...sys, position: cmd.prevPosition } : sys,
            ),
          },
        }));
        await api(`/api/maps/${activeMapId}/systems/${cmd.systemId}`, {
          method: 'PATCH',
          body: JSON.stringify({ position: cmd.prevPosition }),
        }).catch(console.error);
        break;
      }

      case 'update_system': {
        set((s) => ({
          map: {
            ...s.map,
            systems: s.map.systems.map((sys) =>
              sys.id === cmd.systemId ? { ...sys, ...cmd.prev } : sys,
            ),
          },
        }));
        await api(`/api/maps/${activeMapId}/systems/${cmd.systemId}`, {
          method: 'PATCH',
          body: JSON.stringify(cmd.prev),
        }).catch(console.error);
        break;
      }

      case 'add_connection': {
        // A real stargate stays, even when it was just drawn.
        const added = get().map.connections.find((c) => c.id === cmd.connectionId);
        if (isProtectedGate(added, get().map)) {
          toast.error(i18n.t('connPanel.gateProtected'));
          break;
        }
        set((s) => ({
          selectedConnectionId: s.selectedConnectionId === cmd.connectionId ? null : s.selectedConnectionId,
          map: {
            ...s.map,
            connections: s.map.connections.filter((c) => c.id !== cmd.connectionId),
          },
        }));
        await api(`/api/maps/${activeMapId}/connections/${cmd.connectionId}`, { method: 'DELETE' }).catch(console.error);
        break;
      }

      case 'remove_connection': {
        void restoreScoutFor([cmd.connection.id], scoutDeps);
        set((s) => ({
          map: {
            ...s.map,
            connections: [...s.map.connections, cmd.connection],
          },
        }));
        // Put back the server's copy, jump log included; fall back to
        // re-creating it as drawn when there is none.
        const back = await api<{ connections: MapConnection[] }>(
          `/api/maps/${activeMapId}/connections/${cmd.connection.id}/restore`, { method: 'POST' },
        ).catch(() => null);
        if (back) {
          set((s) => ({
            map: {
              ...s.map,
              connections: [
                ...s.map.connections.filter((c) => c.id !== cmd.connection.id),
                ...back.connections,
              ],
            },
          }));
          break;
        }
        await api(`/api/maps/${activeMapId}/connections`, {
          method: 'POST',
          body: JSON.stringify({ ...cmd.connection }),
        }).catch(console.error);
        break;
      }

      case 'update_connection': {
        if (cmd.prev.broken === false) void restoreScoutFor([cmd.connectionId], scoutDeps);
        // Putting an older roll plan back is a new save of it.
        let prev = cmd.prev;
        if ('rollPlan' in prev) {
          const now = get().map.connections.find((c) => c.id === cmd.connectionId);
          prev = { ...prev, rollPlan: nextSave(readPlan(prev.rollPlan), readPlan(now?.rollPlan)) };
        }
        set((s) => ({
          map: {
            ...s.map,
            connections: s.map.connections.map((c) =>
              c.id === cmd.connectionId ? { ...c, ...prev } : c,
            ),
          },
        }));
        const send = () => api(`/api/maps/${activeMapId}/connections/${cmd.connectionId}`, {
          method: 'PATCH',
          body: JSON.stringify(prev),
        });
        await ('rollPlan' in prev ? inOrder(cmd.connectionId, send) : send()).catch((err) => {
          const cur = rollConflict(err);
          if (cur) applyRollConflict(cmd.connectionId, cur);
          else console.error(err);
        });
        break;
      }

      case 'batch': {
        for (const subCmd of [...cmd.commands].reverse()) {
          await applyUndo(subCmd);
        }
        break;
      }
      case 'run': {
        await cmd.run();
        break;
      }
    }
  }

  return {
    maps: [],
    maxMaps: 10,
    iskMapsEnabled: false,
    maxCorpMaps: 5,
    corpMapCount: 0,
    maxAllianceMaps: 5,
    allianceMapCount: 0,
    activeMapId: null,
    map: emptyMap(),
    selectedSystemId: null,
    selectViaJump: false,
    selectedConnectionId: null,
    currentSystemId: null,
    snapToGrid: false,
    compactMode: false,
    panelSideBySide: readUserSetting<boolean>('nexum.panelSideBySide', false),
    setPanelSideBySide: (v) => { writeUserSetting('nexum.panelSideBySide', v); set({ panelSideBySide: v }); },
    mapSettingsOpen: false,
    setMapSettingsOpen: (v) => set({ mapSettingsOpen: v }),
    settingsCategory: null,
    settingsQuery: '',
    openSettingsAt: (category, query = '') =>
      set({ mapSettingsOpen: true, mapConfigOpen: false, settingsCategory: category, settingsQuery: query }),
    mapConfigOpen: false,
    mapConfigCategory: null,
    mapConfigQuery: '',
    setMapConfigOpen: (v) => set(v
      ? { mapConfigOpen: true, mapSettingsOpen: false, mapConfigCategory: null, mapConfigQuery: '' }
      : { mapConfigOpen: false }),
    openMapConfigAt: (category, query = '') =>
      set({ mapConfigOpen: true, mapSettingsOpen: false, mapConfigCategory: category, mapConfigQuery: query }),
    connectSourceId: null,
    setConnectSource: (id) => set({ connectSourceId: id }),
    showMinimap: true,
    uniformSize: true,
    showStatics: true,
    connectionThickness: 'standard',
    routeMode:   'shortest',
    uiZoom: 1,
    // Initial value is read from localStorage (pre-hydration) and then
    // updated by the user-settings hydrate when /auth/me arrives. The
    // setter writes through to both, keeping cross-tab + cross-device.
    trackJumps:  readUserSetting<boolean>('nexum.trackJumps', true),
    uniformWidth:  0,
    uniformHeight: 0,
    easyConnect: false,
    mapOptionsOpen: false,
    edgeStyle: 'bezier',
    autoLayoutPending: false,
    fitViewPending: false,
    centerRequestEveId: null,
    centerRequestNodeId: null,
    centerRequestPoint: null,
    mapKeyOpen: false,
    setMapKeyOpen: (open) => set((st) => ({ mapKeyOpen: typeof open === 'function' ? open(st.mapKeyOpen) : open })),
    routeHighlight: null,
    pinnedRouteHighlight: null,
    routeOrigin: null,
    routeFromSystem: null,
    setRouteFromSystem: (o) => set({ routeFromSystem: o }),
    sigRev: {},
    bumpSigRev: (systemId) =>
      set((s) => ({ sigRev: { ...s.sigRev, [systemId]: (s.sigRev[systemId] ?? 0) + 1 } })),
    structRev: {},
    anomRev: {},
    dscanRev: {},
    bumpDscanRev: (eveSystemId) =>
      set((s) => ({ dscanRev: { ...s.dscanRev, [eveSystemId]: (s.dscanRev[eveSystemId] ?? 0) + 1 } })),
    sigTypesBySystem: {},
    sigIndexMapId: null,
    setSigIndexMapId: (id) => set({ sigIndexMapId: id }),
    sigIndexRev: null,
    setSigIndexRev: (rev) => set({ sigIndexRev: rev }),
    lastScanBySystem: {},
    setLastScanBulk: (next) => set((s) => {
      const v = shareRecord(s.lastScanBySystem, next);
      return v === s.lastScanBySystem ? s : { lastScanBySystem: v };
    }),
    markScanned: (systemId) => set((st) => ({ lastScanBySystem: { ...st.lastScanBySystem, [systemId]: Date.now() } })),
    scanAgeView: false,
    setScanAgeView: (scanAgeView) => set({ scanAgeView, collapseNow: Math.floor(Date.now() / 60_000) * 60_000 }),
    scanBySystem: {},
    setScanBulk: (next) => set((s) => {
      const v = shareRecord(s.scanBySystem, next);
      return v === s.scanBySystem ? s : { scanBySystem: v };
    }),
    setSystemScan: (systemId, value) => set((st) => ({
      scanBySystem: { ...st.scanBySystem, [systemId]: value },
    })),
    setSigTypesBulk: (next) => set((s) => {
      const v = shareRecord(s.sigTypesBySystem, next);
      return v === s.sigTypesBySystem ? s : { sigTypesBySystem: v };
    }),
    setSystemSigTypes: (systemId, types) => set((s) => ({
      sigTypesBySystem: { ...s.sigTypesBySystem, [systemId]: types },
    })),
    contentBySystem: {},
    setContentBulk: (next) => set((s) => {
      const v = shareRecord(s.contentBySystem, next);
      return v === s.contentBySystem ? s : { contentBySystem: v };
    }),
    whSigsBySystem: {},
    setWhSigsBulk: (next) => set((s) => {
      const v = shareRecord(s.whSigsBySystem, next);
      return v === s.whSigsBySystem ? s : { whSigsBySystem: v };
    }),
    setSystemWhSigs: (systemId, sigs) => set((s) => ({
      whSigsBySystem: { ...s.whSigsBySystem, [systemId]: sigs },
    })),
    leadsToClassesBySystem: {},
    setLeadsToClasses: (next) => set((s) => {
      const v = shareRecord(s.leadsToClassesBySystem, next);
      return v === s.leadsToClassesBySystem ? s : { leadsToClassesBySystem: v };
    }),
    undivedWhBySystem: {},
    setUndivedWhBulk: (next) => set((s) => {
      const v = shareRecord(s.undivedWhBySystem, next);
      return v === s.undivedWhBySystem ? s : { undivedWhBySystem: v };
    }),
    contentFilter: { sigTypes: [], anomTypes: [], nameQuery: '', undivedWh: false, missingStatics: false },
    setContentFilter: (next) => set((s) => ({ contentFilter: { ...s.contentFilter, ...next } })),
    clearContentFilter: () => set({ contentFilter: { sigTypes: [], anomTypes: [], nameQuery: '', undivedWh: false, missingStatics: false } }),
    spaceView: 'all',
    setSpaceView: (spaceView) => set({ spaceView }),
    shipView: 'any',
    setShipView: (shipView) => set({ shipView }),
    collapseHours: 0,
    collapseNow: 0,
    setCollapseHours: (collapseHours) => set({ collapseHours, collapseNow: Math.floor(Date.now() / 60_000) * 60_000 }),
    tickCollapseNow: () => set({ collapseNow: Math.floor(Date.now() / 60_000) * 60_000 }),
    mapSidebarWidth: setSidebarWidthVar(loadMapSidebarWidth()),
    setMapSidebarWidth: (mapSidebarWidth) => { setSidebarWidthVar(mapSidebarWidth); set({ mapSidebarWidth }); },
    fleetTransit: null,
    openFleetTransit: (to = null) => set({ fleetTransit: { to } }),
    closeFleetTransit: () => set({ fleetTransit: null, routeHighlight: null }),
    panelOrder: ['activity', 'pvp', 'killboard', 'notes', 'signatures', 'anomalies', 'structures', 'npcStations'],
    undoStack: [],

    pushUndo: (cmd) =>
      set((s) => ({ undoStack: [...s.undoStack.slice(-(MAX_UNDO - 1)), cmd] })),

    undo: async () => {
      const { undoStack } = get();
      if (undoStack.length === 0) return;
      const cmd = undoStack[undoStack.length - 1];
      set((s) => ({ undoStack: s.undoStack.slice(0, -1) }));
      await applyUndo(cmd);
    },

    applyUndoCommand: (cmd) => applyUndo(cmd),

    applyPreferences: ({ compactMode, snapToGrid, showMinimap, uniformSize, showStatics, easyConnect, connectionThickness, routeMode, uiZoom, panelOrder }) => {
      // Whitelist of valid panel keys. `standings` was briefly a panel here
      // — kept in the filter so any persisted occurrence is silently
      // dropped on load now that standings live inline in the sov section.
      const all = ['activity', 'pvp', 'killboard', 'notes', 'signatures', 'anomalies', 'structures', 'npcStations'];
      const merged = [
        ...panelOrder.filter((p) => all.includes(p)),
        ...all.filter((p) => !panelOrder.includes(p)),
      ];
      const VALID_THICK = new Set(['thin', 'standard', 'thick', 'extra']);
      const safeThickness = (VALID_THICK.has(connectionThickness) ? connectionThickness : 'standard') as 'thin' | 'standard' | 'thick' | 'extra';
      const VALID_ROUTE = new Set(['shortest', 'secure', 'safer']);
      const safeRouteMode = (VALID_ROUTE.has(routeMode) ? routeMode : 'shortest') as 'shortest' | 'secure' | 'safer';
      const safeZoom = Number.isFinite(uiZoom) ? Math.min(1.5, Math.max(0.8, uiZoom)) : 1;
      set({ compactMode, snapToGrid, showMinimap, uniformSize, showStatics, easyConnect, connectionThickness: safeThickness, routeMode: safeRouteMode, uiZoom: safeZoom, panelOrder: merged });
    },

    setPanelOrder: (order) => {
      set({ panelOrder: order });
      savePref({ panelOrder: order });
    },

    // ── Maps management ───────────────────────────────────────────────────────

    loadMaps: async () => {
      const { maps, maxMaps, iskMapsEnabled, maxCorpMaps, corpMapCount, maxAllianceMaps, allianceMapCount } = await api<{ maps: MapListItem[]; maxMaps: number; iskMapsEnabled?: boolean; maxCorpMaps: number; corpMapCount: number; maxAllianceMaps: number; allianceMapCount: number }>('/api/maps');
      const activeId = get().activeMapId;
      set({ maps, maxMaps, iskMapsEnabled: !!iskMapsEnabled, maxCorpMaps, corpMapCount, maxAllianceMaps, allianceMapCount });

      // Pick an initial map if none is active yet, falling back to the
      // user's last-viewed id when it's still in the list.
      if (maps.length > 0 && !activeId) {
        const savedId = localStorage.getItem('nexum.lastMapId');
        const target = savedId && maps.find((m) => m.id === savedId) ? savedId : maps[0].id;
        await get().switchMap(target);
        return;
      }

      // Revocation detection: if the active map vanished from the list
      // since last refresh, the owner has revoked the user's grant (or
      // deleted the map). Toast and switch to whatever's still available.
      if (activeId && !maps.find((m) => m.id === activeId)) {
        toast.info('Your access to that map was revoked');
        if (maps.length > 0) {
          await get().switchMap(maps[0].id);
        } else {
          set({ map: emptyMap(), activeMapId: null });
          localStorage.removeItem('nexum.lastMapId');
        }
      }
    },

    switchMap: async (id) => {
      // Cancel pending writes from the outgoing map — otherwise a debounced
      // rename or position-save fires against the next map after switch.
      for (const t of nameTimers.values()) clearTimeout(t);
      nameTimers.clear();
      // Moves carry their own map's id, so send them now rather than drop
      // them: a system moved just before the switch keeps its place.
      for (const id of [...pendingMoves.keys()]) flushMoves(id);

      // Re-selecting the CURRENT map is a resync (SSE reconnect after the tab
      // was backgrounded, or the merge resync event), not a real switch. Keep
      // the user's selection + current system across it so alt-tabbing to EVE
      // and back doesn't drop the system they had open for pasting sigs.
      const isResync = id === get().activeMapId;
      const prev = isResync
        ? { sel: get().selectedSystemId, conn: get().selectedConnectionId, current: get().currentSystemId }
        : { sel: null, conn: null, current: null };

      try {
        const map = await api<WormholeMap>(`/api/maps/${id}`);
        // Older payloads / share responses may omit routes — normalise so the
        // chains slice can always read an array.
        if (!Array.isArray(map.routes)) map.routes = [];
        localStorage.setItem('nexum.lastMapId', id);
        // Drop any preserved ref that no longer exists in the refetched map
        // (e.g. the selected system was deleted while we were disconnected).
        const keepSel     = prev.sel     && map.systems.some((s) => s.id === prev.sel)      ? prev.sel     : null;
        const keepConn    = prev.conn    && map.connections.some((c) => c.id === prev.conn) ? prev.conn    : null;
        const keepCurrent = prev.current && map.systems.some((s) => s.id === prev.current)  ? prev.current : null;
        set({ map, activeMapId: id, selectedSystemId: keepSel, selectedConnectionId: keepConn, currentSystemId: keepCurrent, undoStack: [], sigTypesBySystem: {}, sigIndexMapId: null, sigIndexRev: null, scanBySystem: {}, lastScanBySystem: {}, contentBySystem: {}, whSigsBySystem: {}, undivedWhBySystem: {}, contentFilter: { sigTypes: [], anomTypes: [], nameQuery: '', undivedWh: false, missingStatics: false } });
      } catch (err) {
        // 403/404 — the grant was revoked, or the map was deleted. Reload
        // the list (which will trigger the revocation-detection path above
        // if the active map really is gone) and bail out of the switch.
        const msg = err instanceof Error ? err.message : '';
        if (/→ 40[34]/.test(msg)) {
          await get().loadMaps();
          return;
        }
        throw err;
      }
    },

    createMap: async (name = 'New Map', isCorpMap = false, isAllianceMap = false, skipKspace = false) => {
      const { id } = await api<{ id: string }>('/api/maps', {
        method: 'POST',
        body: JSON.stringify({ name, isCorpMap, isAllianceMap, skipKspace }),
      });
      await get().loadMaps();
      await get().switchMap(id);
    },

    createFromRegion: async (regionId, name, isCorpMap, isAllianceMap = false, skipKspace = false) => {
      const { id } = await api<{ id: string }>('/api/maps/from-region', {
        method: 'POST',
        body: JSON.stringify({ regionId, name, isCorpMap, isAllianceMap, skipKspace }),
      });
      await get().loadMaps();
      await get().switchMap(id);
      // The position2D layout already places stargate-connected systems
      // adjacent (like the in-game map / Dotlan), so we deliberately do NOT run
      // the overlap-spread here — it would push connected systems apart and
      // undo that. Just re-route connection handles to the seeded positions and
      // fit the whole region in view. Deferred so the canvas has mounted the
      // freshly-seeded nodes first. (Users can still hit "Spread Nodes"
      // manually if a region renders too tightly.)
      setTimeout(() => {
        get().optimizeConnections();
        get().requestFitView();
      }, 500);
    },

    deleteMap: async (id) => {
      await api(`/api/maps/${id}`, { method: 'DELETE' });
      const remaining = get().maps.filter((m) => m.id !== id);
      set({ maps: remaining });
      if (get().activeMapId === id) {
        if (remaining.length > 0) {
          await get().switchMap(remaining[0].id);
        } else {
          set({ map: emptyMap(), activeMapId: null });
        }
      }
    },

    // Recipient-side "leave shared map": drops the map from the caller's own list
    // by deleting their personal share grant. The map itself is untouched for its
    // owner and everyone else. Local cleanup mirrors deleteMap (remove from the
    // list, switch away if it was active).
    leaveShare: async (id) => {
      // Two outcomes, decided server-side by which kind of grant it was. A
      // personal grant is deleted and the map is gone from the list; an org
      // grant cannot be (it belongs to everyone in the corp), so the account's
      // opt-out is recorded and the map stays in the payload flagged hidden —
      // which is what lets the switcher offer it back.
      const r = await api<{ ok: boolean; kind?: string }>(
        `/api/maps/${id}/shares/mine`, { method: 'DELETE' });
      const optedOut = r?.kind === 'opted-out';
      set({
        maps: optedOut
          ? get().maps.map((m) => (m.id === id ? { ...m, hiddenByMe: true } : m))
          : get().maps.filter((m) => m.id !== id),
      });
      // Either way it should stop being the map on screen.
      if (get().activeMapId === id) {
        const next = get().maps.find((m) => m.id !== id && !m.hiddenByMe);
        if (next) await get().switchMap(next.id);
        else set({ map: emptyMap(), activeMapId: null });
      }
    },

    restoreShare: async (id) => {
      await api(`/api/maps/${id}/shares/mine/restore`, { method: 'POST' });
      set({ maps: get().maps.map((m) => (m.id === id ? { ...m, hiddenByMe: false } : m)) });
    },

    // ── Map metadata ──────────────────────────────────────────────────────────

    setMapName: (name) => {
      const { activeMapId } = get();
      // Mirror the rename into the maps list so the toolbar dropdown (which
      // renders from `maps`, not the active `map`) updates immediately.
      set((s) => ({
        map:  { ...s.map, name },
        maps: s.maps.map((m) => (m.id === activeMapId ? { ...m, name } : m)),
      }));
      if (!activeMapId) return;
      const existing = nameTimers.get(activeMapId);
      if (existing) clearTimeout(existing);
      nameTimers.set(activeMapId, setTimeout(() => {
        nameTimers.delete(activeMapId);
        api(`/api/maps/${activeMapId}`, { method: 'PATCH', body: JSON.stringify({ name }) }).catch(console.error);
      }, 800));
    },

    setSnapToGrid: (v) => {
      set({ snapToGrid: v });
      savePref({ snapToGrid: v });
    },

    setCompactMode: (v) => {
      set({ compactMode: v });
      // Compact mode changes every node's natural size, so the cached
      // measurements (and the uniform-size max derived from them) are stale.
      // Without this, uniform mode ratchets up: toggling compact off grows the
      // nodes, and the inflated min keeps them measuring big when compact comes
      // back on. Reset forces a clean re-measure of the natural sizes.
      get().resetUniformSizes();
      savePref({ compactMode: v });
    },

    setShowMinimap: (v) => {
      set({ showMinimap: v });
      savePref({ showMinimap: v });
    },

    setUniformSize: (v) => {
      set({ uniformSize: v });
      savePref({ uniformSize: v });
    },

    setShowStatics: (v) => {
      set({ showStatics: v });
      // Same as compact mode: showing/hiding statics changes WH nodes' natural
      // height (and which nodes count toward the uniform max), so re-measure.
      get().resetUniformSizes();
      savePref({ showStatics: v });
    },

    setConnectionThickness: (v) => {
      set({ connectionThickness: v });
      savePref({ connectionThickness: v });
    },

    setRouteMode: (v) => {
      set({ routeMode: v });
      savePref({ routeMode: v });
    },

    setUiZoom: (v) => {
      const clamped = Math.min(1.5, Math.max(0.8, Number.isFinite(v) ? v : 1));
      set({ uiZoom: clamped });
      savePref({ uiZoom: clamped });
    },

    setTrackJumps: (v) => {
      set({ trackJumps: v });
      writeUserSetting('nexum.trackJumps', v);
    },

    reportNodeSize: (id, width, height, countHeight) => {
      // Round + dedupe: ResizeObserver fires sub-pixel updates we don't
      // care about; ignore changes smaller than 1px on either axis and a
      // flag change that doesn't move dimensions.
      const prev = nodeSizes.get(id);
      if (prev
          && Math.abs(prev.w - width) < 1
          && Math.abs(prev.h - height) < 1
          && prev.countHeight === countHeight) return;
      nodeSizes.set(id, { w: width, h: height, countHeight });
      scheduleUniformRecompute();

      // Consume a pending placement fix now we know this node's real size.
      // Only ever moves the node FARTHER from the source (restores the gap when
      // it overlapped); a node already clear of the source is left where the
      // lattice put it, so aligned small nodes are untouched.
      const fix = placementFixes.get(id);
      if (fix) {
        placementFixes.delete(id);
        const st  = get();
        const node = st.map.systems.find((s) => s.id === id);
        const src  = st.map.systems.find((s) => s.id === fix.sourceId);
        if (node && src) {
          const snap = st.snapToGrid ? roundToGrid : (n: number) => n;
          let { x, y } = node.position;
          let moved = false;
          if (fix.fixY && y + height > src.position.y - PLACEMENT_GAP) {
            y = snap(src.position.y - PLACEMENT_GAP - height);
            moved = true;
          }
          if (fix.fixX && x + width > src.position.x - PLACEMENT_GAP) {
            x = snap(src.position.x - PLACEMENT_GAP - width);
            moved = true;
          }
          if (moved) st.moveSystem(id, { x, y }, { skipUndo: true });
        }
      }
    },
    forgetNodeSize: (id) => {
      // NB: do NOT drop a pending placementFix here. forgetNodeSize fires on
      // every ResizeObserver-effect cleanup — including React StrictMode's
      // setup/cleanup/setup double-invoke in dev — which would wipe the fix
      // before the real measure consumes it. The fix is cleared in
      // reportNodeSize (on apply) or removeSystem (on real removal).
      if (!nodeSizes.delete(id)) return;
      scheduleUniformRecompute();
    },

    // Drop every cached natural size and reset the broadcast uniform
    // dimensions to 0. Every SystemNode unclamps for one render,
    // ResizeObserver fires with the natural sizes, the store rebuilds
    // the max, and the clamp reapplies — all within a couple of frames.
    // Invoked when font scaling changes the natural sizes underneath us.
    resetUniformSizes: () => {
      nodeSizes.clear();
      const cur = get();
      if (cur.uniformWidth !== 0 || cur.uniformHeight !== 0) {
        set({ uniformWidth: 0, uniformHeight: 0 });
      }
    },

    setEasyConnect: (v) => {
      set({ easyConnect: v });
      savePref({ easyConnect: v });
    },
    setMapOptionsOpen: (v) => set({ mapOptionsOpen: v }),
    setEdgeStyle: (v) => set({ edgeStyle: v }),
    requestAutoLayout: () => set({ autoLayoutPending: true }),
    clearAutoLayoutPending: () => set({ autoLayoutPending: false }),
    requestFitView: () => set({ fitViewPending: true }),
    clearFitView: () => set({ fitViewPending: false }),

    requestCenterOnEveSystem: (eveSystemId) => set({ centerRequestEveId: eveSystemId }),
    requestCenterOnNode: (nodeId) => set({ centerRequestNodeId: nodeId }),
    requestCenterOnPoint: (centerRequestPoint) => set({ centerRequestPoint }),
    clearCenterRequest: () => set({ centerRequestEveId: null, centerRequestNodeId: null, centerRequestPoint: null }),
    setRouteHighlight: (v) => set({ routeHighlight: v }),
    setPinnedRouteHighlight: (v) => set({ pinnedRouteHighlight: v }),

    setRouteOrigin: (o) => set({ routeOrigin: o }),

    // ── Systems ───────────────────────────────────────────────────────────────

    addSystem: (name, systemClass, position, opts = {}) => {
      const { eveSystemId = null, effect = 'none', statics = [], regionName = null, npcType = null } = opts;
      const { activeMapId } = get();
      const id = uuid();

      set((s) => {
        // No duplicates on a map — enforced server-side too via a partial
        // unique index on (map_id, eve_system_id). Resolved-system nodes
        // dedupe by eve_system_id; placeholder nodes (no eve id) dedupe by
        // name so the user can't accidentally add "Unknown" twice either.
        const duplicate = s.map.systems.some((sys) =>
          eveSystemId !== null
            ? sys.eveSystemId === eveSystemId
            : sys.eveSystemId === null && sys.name.toLowerCase() === name.toLowerCase(),
        );
        if (duplicate) return {};
        return {
          map: {
            ...s.map,
            updatedAt: new Date().toISOString(),
            systems: [
              ...s.map.systems,
              { id, eveSystemId, name, systemClass, effect, statics, regionName, npcType,
                position, status: 'unknown', isHome: s.map.systems.length === 0, locked: false, notes: '',
                labels: [], customLabels: [],
                lastActivityAt: new Date().toISOString() },
            ],
          },
        };
      });

      const added = get().map.systems.find((s) => s.id === id);
      if (added) {
        get().pushUndo({ type: 'add_system', systemId: id });
        if (activeMapId) {
          const url  = `/api/maps/${activeMapId}/systems`;
          const body = JSON.stringify({ ...added });
          const createP = api<{ system?: { security?: number | null; eveSystemId?: number | null } }>(url, { method: 'POST', body })
            .then((resp) => {
              // Backfill server-derived fields (SDE security, resolved eve id)
              // onto the optimistic node — addSystem can't know these, and the
              // live-sync echo is suppressed for the originating client, so
              // without this the node would lack sec status until a reload.
              const srv = resp?.system;
              if (!srv) return;
              set((s) => ({
                map: {
                  ...s.map,
                  systems: s.map.systems.map((sys) =>
                    sys.id === id
                      ? {
                          ...sys,
                          ...(srv.security != null ? { security: srv.security } : {}),
                          ...(srv.eveSystemId != null ? { eveSystemId: srv.eveSystemId } : {}),
                        }
                      : sys),
                },
              }));
            })
            .catch((err) => {
              // The server refused the row outright — most often because the
              // system is already on this map (uq_map_systems_eve_system). The
              // optimistic node has to go: left standing it looks like a real
              // duplicate that has to be deleted by hand, while existing
              // nowhere but this tab. Queueing it would only retry a refusal.
              if (isPermanentRejection(err)) {
                console.warn(`[map] system "${added.name}" rejected by the server; dropping the local copy`);
                set((s) => ({
                  map: { ...s.map, systems: s.map.systems.filter((sys) => sys.id !== id) },
                }));
                return;
              }
              enqueue(`addSystem:${added.name}`, url, 'POST', body);
            });
          // Publish the settle signal so the jump's connection POST and the
          // system panel's sig/structure/anomaly GETs wait for the row to exist
          // instead of racing it. Never rejects; self-cleans after settling.
          systemCreatePromises.set(id, createP);
          void createP.finally(() => systemCreatePromises.delete(id));
        }
      }

      return id;
    },

    updateSystem: (id, updates, opts) => {
      const { activeMapId, map } = get();
      if (!opts?.skipUndo) {
        const sys = map.systems.find((s) => s.id === id);
        if (sys) {
          const prev: Partial<MapSystem> = {};
          for (const key of Object.keys(updates) as Array<keyof typeof updates>) {
            (prev as Record<string, unknown>)[key] = sys[key as keyof MapSystem];
          }
          get().pushUndo({ type: 'update_system', systemId: id, prev });
        }
      }
      set((s) => ({
        map: {
          ...s.map,
          updatedAt: new Date().toISOString(),
          systems: s.map.systems.map((sys) => (sys.id === id ? { ...sys, ...updates } : sys)),
        },
      }));

      // A system's class can arrive AFTER the holes touching it already have a
      // type -- jumping into an unresolved placeholder names the system first
      // and classifies it a moment later. Size depends on both ends (a hole
      // touching a C1 caps at medium), so re-derive this system's connections
      // once its class is known, or that cap would only ever be applied by
      // opening the connection panel.
      if (typeof updates.systemClass === 'string') {
        const after = get().map;
        for (const c of after.connections) {
          if (c.sourceId !== id && c.targetId !== id) continue;
          if (c.connectionType !== 'standard' || !c.type) continue;
          const a = after.systems.find((sy) => sy.id === c.sourceId);
          const b = after.systems.find((sy) => sy.id === c.targetId);
          const size = inferredSize({
            code: c.type, whTypes: wormholeTypesSnapshot(),
            currentSize: c.size, classA: a?.systemClass, classB: b?.systemClass,
          });
          if (size && size !== c.size) get().updateConnection(c.id, { size });
        }
      }
      if (activeMapId) {
        const url  = `/api/maps/${activeMapId}/systems/${id}`;
        const body = JSON.stringify(updates);
        api(url, { method: 'PATCH', body }).catch(() =>
          enqueue(`updateSystem:${id}`, url, 'PATCH', body),
        );
      }
    },

    lockSystem: (id) => {
      const { map } = get();
      const sys = map.systems.find((s) => s.id === id);
      if (sys) get().pushUndo({ type: 'update_system', systemId: id, prev: { locked: sys.locked } });

      set((s) => ({
        map: {
          ...s.map,
          updatedAt: new Date().toISOString(),
          systems: s.map.systems.map((sys) =>
            sys.id === id ? { ...sys, locked: !sys.locked } : sys,
          ),
        },
      }));
      const { activeMapId, map: updated } = get();
      if (activeMapId) {
        const updatedSys = updated.systems.find((s) => s.id === id);
        if (updatedSys) {
          const url  = `/api/maps/${activeMapId}/systems/${id}`;
          const body = JSON.stringify({ locked: updatedSys.locked });
          api(url, { method: 'PATCH', body }).catch(() =>
            enqueue(`lockSystem:${id}`, url, 'PATCH', body),
          );
        }
      }
    },

    removeSystems: (ids, farSigs = 'clear') => {
      // Worked out before any goes: each removal takes its links off the map.
      const going = new Set(ids);
      const linked = new Map<string, string[]>(ids.map((id) => [id, []]));
      for (const c of get().map.connections) {
        if (!going.has(c.sourceId) || !going.has(c.targetId)) continue;
        linked.get(c.sourceId)!.push(c.targetId);
        linked.get(c.targetId)!.push(c.sourceId);
      }
      for (const id of going) get().removeSystem(id, { farSigs, alsoRemoving: linked.get(id) });
    },

    removeSystem: (id, { farSigs = 'clear', alsoRemoving = [] } = {}) => {
      placementFixes.delete(id);
      const { activeMapId, map } = get();
      const sys = map.systems.find((s) => s.id === id);
      const affectedConns = map.connections.filter((c) => c.sourceId === id || c.targetId === id);
      if (sys) get().pushUndo({ type: 'remove_system', system: sys, connections: affectedConns });
      void collapseScoutFor(goneLinks(affectedConns, map.systems), scoutDeps);

      set((s) => ({
        selectedSystemId: s.selectedSystemId === id ? null : s.selectedSystemId,
        map: {
          ...s.map,
          updatedAt: new Date().toISOString(),
          systems: s.map.systems.filter((sys) => sys.id !== id),
          connections: s.map.connections.filter((c) => c.sourceId !== id && c.targetId !== id),
        },
      }));
      if (activeMapId) {
        const url = `/api/maps/${activeMapId}/systems/${id}`;
        const body = JSON.stringify({ farSigs, alsoRemoving });
        gatedDelete(() => api(url, { method: 'DELETE', body })).catch(() =>
          enqueue(`removeSystem:${id}`, url, 'DELETE', body),
        );
      }
    },

    moveSystem: (id, position, opts) => {
      const { activeMapId, map } = get();
      if (!opts?.skipUndo) {
        const sys = map.systems.find((s) => s.id === id);
        if (sys) get().pushUndo({ type: 'move_system', systemId: id, prevPosition: sys.position });
      }

      set((s) => ({
        map: {
          ...s.map,
          systems: s.map.systems.map((sys) => (sys.id === id ? { ...sys, position } : sys)),
        },
      }));
      if (activeMapId) syncMove(activeMapId, id, position);
    },

    // ── Connections ───────────────────────────────────────────────────────────

    addConnection: (sourceId, targetId, sourceHandle = null, targetHandle = null, init) => {
      const { activeMapId } = get();
      const id = uuid();

      set((s) => {
        const already = s.map.connections.some(
          (c) =>
            (c.sourceId === sourceId && c.targetId === targetId) ||
            (c.sourceId === targetId && c.targetId === sourceId),
        );
        if (already) return {};
        return {
          map: {
            ...s.map,
            updatedAt: new Date().toISOString(),
            connections: [
              ...s.map.connections,
              { id, sourceId, targetId, sourceHandle, targetHandle,
                type: null, connectionType: 'standard',
                massStatus: null, timeStatus: null, size: 'large',
                massUsed: 0, eolAt: null,
                sourceSignatureId: null, targetSignatureId: null, broken: false,
                flagIcon: null, flagNote: null, flagBlink: false, flagColor: null,
                createdAt: new Date().toISOString(),
                ...init },
            ],
          },
        };
      });

      const conn = get().map.connections.find((c) => c.id === id);
      if (conn) {
        get().pushUndo({ type: 'add_connection', connectionId: id });
        if (activeMapId) {
          const url  = `/api/maps/${activeMapId}/connections`;
          // Pass the endpoints' eve ids so the server can gate-classify directly
          // from map_stargates without waiting for both system rows to commit —
          // a jump POSTs the new system and this connection near-simultaneously.
          const systemsNow  = get().map.systems;
          const sourceEveId = systemsNow.find((s) => s.id === conn.sourceId)?.eveSystemId ?? null;
          const targetEveId = systemsNow.find((s) => s.id === conn.targetId)?.eveSystemId ?? null;
          const body = JSON.stringify({ ...conn, sourceEveId, targetEveId });
          // On a jump the endpoint system(s) are being created this same tick;
          // wait for their create POST to land before POSTing the connection, or
          // its FK to map_systems violates (server 409) and the classification
          // resolves 'unknown' — which makes the jump-confirm skip auto-filling
          // the hole's leads-to. Endpoints that already exist resolve to null and
          // don't wait.
          const endpointsReady = Promise.all([
            awaitSystemCreate(conn.sourceId),
            awaitSystemCreate(conn.targetId),
          ]);
          const classifyP = endpointsReady
            .then(() => api<{ ok: boolean; connectionType?: string }>(url, { method: 'POST', body }))
            .then((r) => {
              // Server may auto-classify an in-game gate (stargate-adjacent
              // systems). Reflect it locally so the chain/edge updates without
              // a reload.
              const ct = r?.connectionType ?? 'standard';
              if (ct !== 'standard') {
                set((s) => ({
                  map: { ...s.map, connections: s.map.connections.map((c) =>
                    c.id === id ? { ...c, connectionType: ct as MapConnection['connectionType'] } : c) },
                }));
              }
              return ct;
            })
            .catch((err) => {
              // Same reasoning as addSystem: a refused connection that stays on
              // the map is a link the server has never heard of.
              if (isPermanentRejection(err)) {
                console.warn(`[map] connection ${id} rejected by the server; dropping the local copy`);
                set((s) => ({
                  map: { ...s.map, connections: s.map.connections.filter((c) => c.id !== id) },
                }));
                return 'unknown';
              }
              enqueue(`addConnection:${id}`, url, 'POST', body);
              return 'unknown';
            });
          connClassPromises.set(id, classifyP);
          void classifyP.finally(() => connClassPromises.delete(id));
        }
      }

      return id;
    },

    updateConnection: (id, updates) => {
      const { activeMapId, map } = get();
      const conn = map.connections.find((c) => c.id === id);

      // Retyping a protected stargate removes it as surely as deleting it.
      if (updates.connectionType !== undefined && updates.connectionType !== 'gate'
          && isProtectedGate(conn, map)) {
        toast.error(i18n.t('connPanel.gateProtected'));
        return;
      }

      // Size follows from the wormhole type, so derive it HERE rather than in
      // the connection panel. It used to be inferred only while that panel was
      // open, which is why a freshly jumped hole sat at the 'large' default
      // until somebody happened to click it -- a frigate hole could show L for
      // the whole session and then "snap" on reload.
      //
      // Only when the type is what changed, and only when the caller has not
      // set a size itself (the Thera/Turnur copy knows the feed's size and
      // should win). Unknown or not-yet-loaded types yield null and leave the
      // size alone, so this degrades to today's behaviour rather than guessing.
      if (conn && typeof updates.type === 'string' && updates.size === undefined) {
        const src = map.systems.find((sy) => sy.id === conn.sourceId);
        const tgt = map.systems.find((sy) => sy.id === conn.targetId);
        const size = inferredSize({
          code: updates.type,
          whTypes: wormholeTypesSnapshot(),
          currentSize: updates.size ?? conn.size,
          classA: src?.systemClass,
          classB: tgt?.systemClass,
        });
        if (size && size !== conn.size) updates = { ...updates, size };
      }

      if (conn) {
        const prev: Partial<MapConnection> = {};
        for (const key of Object.keys(updates) as Array<keyof typeof updates>) {
          (prev as Record<string, unknown>)[key] = conn[key as keyof MapConnection];
        }
        get().pushUndo({ type: 'update_connection', connectionId: id, prev });
      }
      set((s) => ({
        map: {
          ...s.map,
          updatedAt: new Date().toISOString(),
          connections: s.map.connections.map((c) => (c.id === id ? { ...c, ...updates } : c)),
        },
      }));
      if (conn && updates.broken === true && !conn.broken) void collapseScoutFor(goneLinks([conn], map.systems), scoutDeps);
      if (conn && updates.broken === false && conn.broken) void restoreScoutFor([id], scoutDeps);
      if (activeMapId) {
        const url  = `/api/maps/${activeMapId}/connections/${id}`;
        const body = JSON.stringify(updates);
        const send = () => api(url, { method: 'PATCH', body });
        ('rollPlan' in updates ? inOrder(id, send) : send()).catch((err) => {
          // A roll plan save made from an out-of-date plan: nothing was saved.
          const cur = rollConflict(err);
          if (cur) { applyRollConflict(id, cur); return; }
          // A jump type the server won't accept (a protected stargate, or one
          // the SDE rules out): show the type it really has, don't retry.
          if (conn && updates.connectionType !== undefined && isPermanentRejection(err)) {
            set((s) => ({
              map: { ...s.map, connections: s.map.connections.map((c) =>
                c.id === id ? { ...c, connectionType: conn.connectionType } : c) },
            }));
            return;
          }
          enqueue(`updateConnection:${id}`, url, 'PATCH', body);
        });
      }
    },

    optimizeConnections: () => {
      const { map } = get();
      const posById = new Map(map.systems.map((s) => [s.id, s.position] as const));
      const flowerDir = flowerDirection(map);
      const sideLocks = sideLocksOf(map.systems);
      for (const conn of map.connections) {
        const src = posById.get(conn.sourceId);
        const tgt = posById.get(conn.targetId);
        if (!src || !tgt) continue;
        const { sourceHandle, targetHandle } = routeHandles(conn, src, tgt, flowerDir, sideLocks);
        if (conn.sourceHandle !== sourceHandle || conn.targetHandle !== targetHandle) {
          get().updateConnection(conn.id, { sourceHandle, targetHandle });
        }
      }
    },

    removeConnection: (id) => {
      const { activeMapId, map } = get();
      const conn = map.connections.find((c) => c.id === id);
      // Every way of deleting an edge (menu, Delete key, panel) lands here, so
      // the stargate guard lives here too. The server enforces the same rule.
      if (isProtectedGate(conn, map)) {
        toast.error(i18n.t('connPanel.gateProtected'));
        return;
      }
      if (conn) get().pushUndo({ type: 'remove_connection', connection: conn });
      if (conn) void collapseScoutFor(goneLinks([conn], map.systems), scoutDeps);

      set((s) => ({
        selectedConnectionId: s.selectedConnectionId === id ? null : s.selectedConnectionId,
        map: {
          ...s.map,
          updatedAt: new Date().toISOString(),
          connections: s.map.connections.filter((c) => c.id !== id),
        },
      }));
      if (activeMapId) {
        const url = `/api/maps/${activeMapId}/connections/${id}`;
        api(url, { method: 'DELETE' }).catch((err) => {
          // Refused (a protected stargate the client couldn't yet tell was
          // one): put the edge back rather than queue a retry of a refusal.
          if (isPermanentRejection(err)) {
            if (conn) {
              set((s) => ({ map: { ...s.map, connections: [...s.map.connections, conn] } }));
              toast.error(i18n.t('connPanel.gateProtected'));
            }
            return;
          }
          enqueue(`removeConnection:${id}`, url, 'DELETE', '');
        });
      }
    },

    addRoute: (name, systemIds, connectionIds) => {
      if (systemIds.length < 2) return null;
      const { activeMapId } = get();
      const id = uuid();
      const now = new Date().toISOString();
      const route: SavedRoute = { id, name, systemIds, connectionIds, createdAt: now, updatedAt: now };
      set((s) => ({ map: { ...s.map, routes: [...(s.map.routes ?? []), route] } }));
      if (activeMapId) {
        const url  = `/api/maps/${activeMapId}/routes`;
        const body = JSON.stringify({ id, name, systemIds, connectionIds });
        api(url, { method: 'POST', body }).catch(() => enqueue(`addRoute:${id}`, url, 'POST', body));
      }
      return id;
    },

    renameRoute: (id, name) => {
      const { activeMapId } = get();
      set((s) => ({
        map: { ...s.map, routes: (s.map.routes ?? []).map((r) => r.id === id ? { ...r, name } : r) },
      }));
      if (activeMapId) {
        const url  = `/api/maps/${activeMapId}/routes/${id}`;
        const body = JSON.stringify({ name });
        api(url, { method: 'PATCH', body }).catch(() => enqueue(`renameRoute:${id}`, url, 'PATCH', body));
      }
    },

    removeRoute: (id) => {
      const { activeMapId } = get();
      set((s) => ({ map: { ...s.map, routes: (s.map.routes ?? []).filter((r) => r.id !== id) } }));
      if (activeMapId) {
        const url = `/api/maps/${activeMapId}/routes/${id}`;
        api(url, { method: 'DELETE' }).catch(() => enqueue(`removeRoute:${id}`, url, 'DELETE', ''));
      }
    },

    reorderRoutes: (orderedIds) => {
      const { activeMapId } = get();
      // Optimistically re-sort the local list to match the dropped order; any
      // route id not in orderedIds (shouldn't happen) keeps its relative tail
      // position so nothing silently disappears.
      set((s) => {
        const byId = new Map((s.map.routes ?? []).map((r) => [r.id, r]));
        const ordered = orderedIds.map((id) => byId.get(id)).filter((r): r is SavedRoute => !!r);
        const rest = (s.map.routes ?? []).filter((r) => !orderedIds.includes(r.id));
        return { map: { ...s.map, routes: [...ordered, ...rest] } };
      });
      if (activeMapId) {
        const url  = `/api/maps/${activeMapId}/routes/order`;
        const body = JSON.stringify({ orderedIds });
        api(url, { method: 'PUT', body }).catch(() => enqueue(`reorderRoutes:${activeMapId}`, url, 'PUT', body));
      }
    },

    selectSystem: (id, opts) => set({ selectedSystemId: id, selectedConnectionId: null, selectViaJump: !!opts?.fromJump }),
    selectConnection: (id) => set({ selectedConnectionId: id, selectedSystemId: null }),
    setCurrentSystem: (id) => set({ currentSystemId: id }),

    applyRemote: (event) => {
      // Surgical state updates only — no API call, no undo entry. Each branch
      // dedupes / no-ops so a stray or out-of-order event can't corrupt state.
      switch (event.type) {
        case 'system.add': {
          const sys = event.system;
          set((s) => s.map.systems.some((x) => x.id === sys.id)
            ? s
            : { map: { ...s.map, systems: [...s.map.systems, sys] } });
          break;
        }
        case 'system.update': {
          set((s) => ({
            map: { ...s.map, systems: s.map.systems.map((x) => x.id === event.id ? { ...x, ...event.updates } : x) },
          }));
          break;
        }
        case 'system.remove': {
          set((s) => ({
            selectedSystemId: s.selectedSystemId === event.id ? null : s.selectedSystemId,
            map: {
              ...s.map,
              systems: s.map.systems.filter((x) => x.id !== event.id),
              connections: s.map.connections.filter((c) => c.sourceId !== event.id && c.targetId !== event.id),
            },
          }));
          break;
        }
        case 'connection.add': {
          const conn = event.connection;
          set((s) => s.map.connections.some((c) => c.id === conn.id)
            ? s
            : { map: { ...s.map, connections: [...s.map.connections, conn] } });
          break;
        }
        case 'connection.update': {
          set((s) => ({
            map: { ...s.map, connections: s.map.connections.map((c) => c.id === event.id ? { ...c, ...event.updates } : c) },
          }));
          break;
        }
        case 'connection.remove': {
          set((s) => ({
            selectedConnectionId: s.selectedConnectionId === event.id ? null : s.selectedConnectionId,
            map: { ...s.map, connections: s.map.connections.filter((c) => c.id !== event.id) },
          }));
          break;
        }
        case 'route.add': {
          const route = event.route;
          set((s) => (s.map.routes ?? []).some((r) => r.id === route.id)
            ? s
            : { map: { ...s.map, routes: [...(s.map.routes ?? []), route] } });
          break;
        }
        case 'route.update': {
          set((s) => ({
            map: { ...s.map, routes: (s.map.routes ?? []).map((r) => r.id === event.id ? { ...r, ...event.updates } : r) },
          }));
          break;
        }
        case 'route.remove': {
          set((s) => ({
            map: { ...s.map, routes: (s.map.routes ?? []).filter((r) => r.id !== event.id) },
          }));
          break;
        }
        case 'route.reorder': {
          set((s) => {
            const byId = new Map((s.map.routes ?? []).map((r) => [r.id, r]));
            const ordered = event.orderedIds.map((id) => byId.get(id)).filter((r): r is SavedRoute => !!r);
            const rest = (s.map.routes ?? []).filter((r) => !event.orderedIds.includes(r.id));
            return { map: { ...s.map, routes: [...ordered, ...rest] } };
          });
          break;
        }
        case 'map.meta': {
          const patch = {
            ...(event.name   !== undefined ? { name:   event.name }   : {}),
            ...(event.locked !== undefined ? { locked: event.locked } : {}),
            ...(event.allowAsMergeSource !== undefined ? { allowAsMergeSource: event.allowAsMergeSource } : {}),
            ...(event.allowAsMergeDestination !== undefined ? { allowAsMergeDestination: event.allowAsMergeDestination } : {}),
            ...(event.skipKspace !== undefined ? { skipKspace: event.skipKspace } : {}),
            ...(event.crossMapSync !== undefined ? { crossMapSync: event.crossMapSync } : {}),
            ...(event.lazyRemoveWormholes !== undefined ? { lazyRemoveWormholes: event.lazyRemoveWormholes } : {}),
            ...(event.collapseGraceHours !== undefined ? { collapseGraceHours: event.collapseGraceHours } : {}),
            ...(event.gateExpiry !== undefined ? { gateExpiry: event.gateExpiry } : {}),
            ...(event.sigMaxAgeDays !== undefined ? { sigMaxAgeDays: event.sigMaxAgeDays } : {}),
            ...(event.bookmarkFormat !== undefined ? { bookmarkFormat: event.bookmarkFormat } : {}),
            ...(event.siteBookmarkFormat !== undefined ? { siteBookmarkFormat: event.siteBookmarkFormat } : {}),
            ...(event.chainNumbering !== undefined ? { chainNumbering: event.chainNumbering } : {}),
            ...(event.theme !== undefined ? { theme: event.theme } : {}),
            ...(event.autoRedraw !== undefined ? { autoRedraw: event.autoRedraw } : {}),
            ...(event.placementPattern !== undefined ? { placementPattern: event.placementPattern } : {}),
            ...(event.placementDirection !== undefined ? { placementDirection: event.placementDirection } : {}),
          };
          set((s) => ({
            map: { ...s.map, ...patch },
            maps: s.maps.map((m) => (m.id === s.activeMapId ? { ...m, ...patch } : m)),
          }));
          break;
        }
        case 'map.resync': {
          // Bulk change (merge) — re-fetch the active map authoritatively.
          // Every viewer gets this at once, so each waits a random moment
          // (up to 2s) rather than all reloading the whole map together.
          const id = get().activeMapId;
          if (id) {
            setTimeout(() => {
              if (get().activeMapId === id) void get().switchMap(id);
            }, Math.random() * 2_000);
          }
          break;
        }
        case 'sig.changed': {
          set((s) => ({ sigRev: { ...s.sigRev, [event.systemId]: (s.sigRev[event.systemId] ?? 0) + 1 } }));
          break;
        }
        case 'structure.changed': {
          set((s) => ({ structRev: { ...s.structRev, [event.systemId]: (s.structRev[event.systemId] ?? 0) + 1 } }));
          break;
        }
        case 'anom.changed': {
          set((s) => ({ anomRev: { ...s.anomRev, [event.systemId]: (s.anomRev[event.systemId] ?? 0) + 1 } }));
          break;
        }
        case 'dscan.changed': {
          get().bumpDscanRev(event.eveSystemId);
          break;
        }
      }
    },
  };
});

// Apply a UI-pref change broadcast by a sibling tab (see savePref). The payload
// IS the store patch — its keys are store fields — so apply it directly, without
// persisting or re-broadcasting (no echo). Compact-mode / statics changes also
// need a uniform-size re-measure here, mirroring their own setters.
// Apply a preferences change made elsewhere (a sibling tab, another device, or
// a linked character sharing settings) without saving or re-broadcasting it.
export function applyRemotePrefs(patch: Record<string, unknown>): void {
  useMapStore.setState(patch as Partial<MapStore>);
  if ('compactMode' in patch || 'showStatics' in patch) useMapStore.getState().resetUniformSizes();
}

if (prefsChannel) {
  prefsChannel.onmessage = (e: MessageEvent) => {
    const patch = e.data as Record<string, unknown> | null;
    if (!patch || typeof patch !== 'object') return;
    applyRemotePrefs(patch);
  };
}
