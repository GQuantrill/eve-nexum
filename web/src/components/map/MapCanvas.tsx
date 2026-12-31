import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { loadStars } from '../../utils/starPositions';
import { inSpaceView } from '../../utils/spaceView';
import { routeTo } from '../../utils/routePlannerTarget';
import { useTranslation } from 'react-i18next';
import { useUiLayout } from '../../settings/layout';
import {
  ReactFlow, Background, Controls, ControlButton, MiniMap,
  useNodesState, BackgroundVariant, useReactFlow, ConnectionMode,
  applyNodeChanges,
} from '@xyflow/react';
import type { Connection, Node, Edge, EdgeChange, NodeChange } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { useMapStore, getPlacementCell } from '../../store/mapStore';
import { useAuth } from '../../context/AuthContext';
import { useAccountLocations } from '../../hooks/useAccountLocations';
import { useWatchlistAlerts } from '../../hooks/useWatchlistAlerts';
import { v4 as uuid } from 'uuid';
import { useWatchlist, MAX_WATCH } from '../../hooks/useWatchlist';
import { watchSystems, unwatchSystems, watchEntryFor, watchGroups } from '../../utils/watchSystems';
import { useExitAlerts } from '../../hooks/useExitAlerts';
import { useMapSignatureIndex } from '../../hooks/useMapSignatureIndex';
import { useUndivedWormholeIndex } from '../../hooks/useUndivedWormholeIndex';
import { useLeadsToIndex } from '../../hooks/useLeadsToIndex';
import { useReviveBackedConnections } from '../../hooks/useReviveBackedConnections';
import { useJumpRange } from '../../hooks/useJumpRange';
import { useWormholeTypes } from '../../hooks/useWormholeTypes';
import { useMapReach } from '../../hooks/useMapReach';
import { knownMaxLifeHours, effectiveExpiryMs, lifeBucket, type TimeBucket } from '../../utils/whLifetime';
import { useCanEdit } from '../../hooks/useCanEdit';
import { useMinimapPosition } from '../../hooks/useMinimapPosition';
import { useShareMode } from '../../context/ShareModeContext';
import { SystemNode } from './SystemNode';
import { ConnectionEdge } from './ConnectionEdge';
import { AddSystemModal } from '../ui/AddSystemModal';
import { ContextMenu } from '../ui/ContextMenu';
import { MapNotesLayer } from './MapNotesLayer';
import { ReplayView } from './ReplayView';
import { useMapNotesStore } from '../../store/mapNotesStore';
import { useCanEditContent } from '../../hooks/useCanEditContent';
import type { ContextMenuItem, ContextMenuStripButton } from '../ui/ContextMenu';
import { ConfirmModal } from '../ui/ConfirmModal';
import { clearChainNumbers } from '../../utils/chainClear';
import { MapKey } from './MapKey';
import { shouldSkipConfirm } from '../../utils/confirmPref';
import { systemDisplayName } from '../../utils/systemName';
import {
  PathIcon, MapPinSimpleIcon, HouseIcon, LockIcon, LockOpenIcon,
  XIcon, CheckIcon, PlusIcon, SelectionAllIcon, EyeIcon, CrosshairSimpleIcon, QuestionIcon,
  FolderPlusIcon, NoteIcon, SelectionIcon, ArrowRightIcon, PencilSimpleIcon, GaugeIcon, HourglassIcon, LinkSimpleIcon, LinkBreakIcon, SparkleIcon, ArrowsOutIcon, BookmarkSimpleIcon, TextAaIcon, TrashIcon,
  HashIcon, ProhibitIcon, BroomIcon,
  CopyIcon,
  ClipboardTextIcon,
  DownloadSimpleIcon,
  UploadSimpleIcon,
  UsersThreeIcon,
  CrosshairIcon,
  PushPinIcon,
  NavigationArrowIcon,
  MapTrifoldIcon,
  BinocularsIcon,
  FolderSimpleIcon,
} from '../../icons';
import { PREDEFINED_LABELS } from '../../data/labels';

// Quick-tag character set: all letters then all digits, laid out in the grid
// flyout. A single one of these (or none) marks a system via map_systems.tag.
const TAG_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');

// K-space class values (from solar_systems.class). Only these systems have
// stargates, so the "Add adjacent" menu item is offered for them alone.
const KSPACE_CLASSES = new Set<string>(['HS', 'LS', 'NS']);
type AdjacentSystem = {
  eveSystemId: number; name: string; security: number | null;
  systemClass: string; regionName: string | null;
  /** Which way it lies from the system asked about, on the star map. */
  bearing?: number | null;
};
import { CustomLabelDialog } from '../ui/CustomLabelDialog';
import { PromptModal } from '../ui/PromptModal';
import { FolderAddModal } from '../ui/FolderAddModal';
import { useUsefulFolders } from '../../hooks/useUsefulFolders';
import type { MapSystem, SystemIntel, SystemClass } from '../../types';
import { isDefiniteWormholeHop, isKnownStargateAdjacent, prefetchStargateNeighbors } from '../../utils/stargateAdjacency';
import { isProtectedGate } from '../../utils/gateProtection';
import { api, ApiError } from '../../api/client';
import { truesecColor } from '../../utils/truesec';
import { readUserSetting } from '../../hooks/useUserSetting';
import { linkEndSigs, LINK_SIG_IDS_KEY } from '../../utils/linkSigIds';
import { CONFIRM_KEY_DELETE_KEY } from '../../utils/confirmPref';
import { findFreePosition, placementBearing, normalizePlacement, PLACEMENT_GAP, readPlacementPattern, readPlaceByStars } from '../../hooks/useLocationTracking';
import { CLASS_COLORS } from '../../data/wormholes';
import { cssVarToHex } from '../../utils/cssVar';
import { useJumpRangeStore } from '../../store/jumpRangeStore';
import { useGateJumps } from '../../hooks/useGateJumps';
import { pickHandles, routeHandles, sideLocksOf } from './edgeUtils';
import { flowerDirection } from '../../utils/placement';
import { setLinkLocked } from '../../utils/linkLocks';
import { useLinkEndGestures } from './useLinkEndGestures';
import { setDestination, addWaypoint } from '../../api/waypoint';
import { SendToCharactersModal } from '../ui/SendToCharactersModal';
import { useSendToStore } from '../../store/sendToStore';
import { useIntelStore } from '../../store/intelStore';
import { IntelModal } from '../ui/IntelModal';
import { usePresenceStore } from '../../store/presenceStore';
import { toast } from '../../utils/toastStore';
import { copySystems, pasteSystems, parseClip, reloadAfterPaste } from '../../utils/mapClipboard';
import { ExportSystemsModal } from '../ui/ExportSystemsModal';
import { ImportSystemsModal } from '../ui/ImportSystemsModal';
import { CHAIN_LABEL_RE } from '../../utils/chainNumber';
import i18n from '../../i18n';
import { useCustomIntel } from '../../hooks/useCustomIntel';
import { useUserSetting } from '../../hooks/useUserSetting';
import { FlowerRedraw } from './FlowerRedraw';
import {
  MAP_BG_COLOR_KEY, MAP_BG_COLOR_DEFAULT, MAP_BG_THEME, GRID_COLOR_KEY, GRID_COLOR_AUTO, SHOW_GRID_KEY,
  useMapBgImage, bgImageStyle, useOrgBackgrounds, shownBackground, BG_CHOICE_KEY, BG_CHOICE_DEFAULT,
} from '../../utils/mapBackground';
import { safeColor } from '../../utils/mapMarkers';
import { useCurrentHourKills } from '../../hooks/useCurrentHourKills';
import { useFleet } from '../../hooks/useFleet';
import { HeatmapContext } from '../../context/HeatmapContext';
import { heatValue, heatScale, type HeatMetric } from '../../utils/heatmap';
import {
  heatBySystem, sightsBySystem, sanitiseHeatPilot, sanitiseWatched,
  HEAT_PILOT_KEY, MAP_FILTER_KEY, WATCH_KEY, HIGHLIGHT_KEY, type WatchedPilot, type PilotSight,
} from '../../utils/pilotWatch';
import { PilotSightContext } from '../../context/PilotSightContext';
import { usePilotSightings } from '../../hooks/usePilotSightings';
import { resolveIntelColor } from '../../utils/intelColors';
import { resolveCollisions, PUSH_APART_KEY } from '../../utils/nodeCollisions';
import { useLinkRouting } from '../../hooks/useLinkRouting';
import { ROUTE_LINKS_KEY } from '../../utils/linkRouting';
import { useSeason } from '../../utils/seasonal';
import { Snowfall } from './Snowfall';
import { Bats } from './Bats';
import { AdBanner } from './AdBanner';
import { useAds } from '../../hooks/useAds';

// Shared empties for the heatmap / sightings contexts: a fresh Map each render
// would change the context value and re-render every system node.
const NO_PILOT_HEAT: Map<number, number> = new Map();
const NO_PILOT_SIGHTS: Map<number, PilotSight[]> = new Map();

// Modifier keys that add a system to the current selection on click, alongside
// the shift-drag selection box.
//
// Ctrl on Windows/Linux, Cmd on macOS — NOT both. On a Mac, Ctrl+click IS a
// right-click: it fires `contextmenu`, which opens the node menu, and no click
// event follows. Binding Ctrl there would advertise a gesture that either does
// nothing or fights the context menu, so each platform gets the modifier its
// users already expect for multi-select.
const IS_MAC = typeof navigator !== 'undefined'
  && /mac|iphone|ipad|ipod/i.test(navigator.userAgent);
const MULTI_SELECT_KEYS = ['Shift', IS_MAC ? 'Meta' : 'Control'];

const NODE_TYPES = { system: SystemNode };

// Zoom bounds — shared by the <ReactFlow> props and the inverted-wheel handler.
// Frames to hold the viewport after a docked panel opens/closes, covering the
// 400ms re-fit animation at 60fps with headroom. Short enough that it can't
// noticeably fight a user pan.
const VIEWPORT_HOLD_FRAMES = 32;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2;
// Pointer travel (px) between press and release that still counts as a click.
const NODE_CLICK_DISTANCE = 5;

function resolveOverlaps(
  items: Array<{ id: string; x: number; y: number; w: number; h: number; locked: boolean }>,
  padding = 24,
) {
  const pos = items.map((n) => ({ ...n }));
  for (let iter = 0; iter < 500; iter++) {
    let anyMoved = false;
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        const a = pos[i], b = pos[j];
        if (a.locked && b.locked) continue;
        const olR = (a.x + a.w + padding) - b.x;
        const olL = (b.x + b.w + padding) - a.x;
        const olB = (a.y + a.h + padding) - b.y;
        const olT = (b.y + b.h + padding) - a.y;
        if (olR <= 0 || olL <= 0 || olB <= 0 || olT <= 0) continue;
        const min = Math.min(olR, olL, olB, olT);
        const canA = !a.locked, canB = !b.locked;
        const aS = canA ? (canB ? min / 2 : min) : 0;
        const bS = canB ? (canA ? min / 2 : min) : 0;
        if      (min === olR) { a.x -= aS; b.x += bS; }
        else if (min === olL) { a.x += aS; b.x -= bS; }
        else if (min === olB) { a.y -= aS; b.y += bS; }
        else                  { a.y += aS; b.y -= bS; }
        anyMoved = true;
      }
    }
    if (!anyMoved) break;
  }
  return pos;
}
const EDGE_TYPES = { connection: ConnectionEdge };

interface CtxMenu {
  screenX: number;
  screenY: number;
  flowX:   number;
  flowY:   number;
  nodeId?: string;
  edgeId?: string;
  selectedNodeIds?: string[]; // snapshot taken at right-click time before RF resets selection
  openedAt?: number;          // Date.now() when opened, so the lifetime submenu can
                              // show the same live bucket as the edge without calling
                              // Date.now() during render (react-compiler purity rule)
}

function systemToNode(sys: MapSystem, selectedId: string | null, easyConnect = false, canEdit = true, dimmed = false, routeHighlighted = false): Node {
  return {
    id: sys.id,
    type: 'system',
    position: sys.position,
    data: { ...sys, selected: sys.id === selectedId, dimmed, routeHighlighted },
    draggable: canEdit && !sys.locked,
    dragHandle: easyConnect ? '.drag-handle' : undefined,
  };
}

// Diameter of the snap-grid dots (Settings > Grid style: Dots).
const SNAP_DOT_SIZE = 1.4;

export function MapCanvas() {
  const { t } = useTranslation();
  const whTypes = useWormholeTypes();
  useMapSignatureIndex();
  useUndivedWormholeIndex();
  useLeadsToIndex();
  useReviveBackedConnections();
  useLinkRouting();
  // Drives the jump-range overlay from the store's staging system, so the
  // "Jump range from here" context-menu action highlights reachable systems
  // even when the Jump Range pane isn't open.
  useJumpRange();
  useWatchlistAlerts();
  useExitAlerts();
  const systems              = useMapStore((s) => s.map.systems);
  const spaceView            = useMapStore((s) => s.spaceView);
  // Ship-size view: links the picked hull can't use, and what it can't reach.
  const shipReach            = useMapReach();
  // The collapse forecast and scan age count from now: move "now" on once a minute.
  const collapseOn           = useMapStore((s) => s.collapseHours > 0 || s.scanAgeView);
  useEffect(() => {
    if (!collapseOn) return;
    const id = setInterval(() => useMapStore.getState().tickCollapseNow(), 60_000);
    return () => clearInterval(id);
  }, [collapseOn]);

  // Where this map's K-space systems lie on the star map, so the next gate
  // jump (or Add connected) from one is placed on the side it really lies,
  // even straight after a reload. Each system is asked for once a session.
  const kspaceIdsKey = useMemo(
    () => systems.filter((s) => s.eveSystemId != null && KSPACE_CLASSES.has(s.systemClass)).map((s) => s.eveSystemId).join(','),
    [systems],
  );
  useEffect(() => {
    if (!kspaceIdsKey) return;
    void loadStars(kspaceIdsKey.split(',').map(Number), (url) => api<Record<string, { x: number; y: number }>>(url));
  }, [kspaceIdsKey]);
  // Systems your own watchlist names (entries that match by name only), which
  // the cleanup actions leave alone.
  const [watchEntries, setWatchEntries] = useWatchlist();
  /** Systems waiting on the name of a new watchlist group. */
  const [newWatchGroupFor, setNewWatchGroupFor] = useState<string[] | null>(null);
  // Useful Systems folders: systems waiting to go in one (null folder = a new one).
  const [usefulFolders] = useUsefulFolders();
  const [folderAdd, setFolderAdd] = useState<{ systems: Array<{ id: number; name: string }>; folderId: string | null } | null>(null);
  const addToWatchlist = (names: string[], group: string | undefined) => {
    const r = watchSystems(watchEntries, names, group, MAX_WATCH, uuid);
    setWatchEntries(r.items);
    if (r.full) toast.error(t('watchlist.max', { count: MAX_WATCH }));
  };
  const watchedNames = useMemo(() => new Set(watchEntries
    .filter((e) => e.match.by === 'system' && !e.criteria?.length)
    .map((e) => (e.match as { query: string }).query.trim().toUpperCase())
    .filter(Boolean)), [watchEntries]);
  const namesOf = (ids: string[]) => ids
    .map((id) => systems.find((s) => s.id === id))
    .filter((s): s is MapSystem => !!s)
    .map((s) => systemDisplayName(s));
  const connections          = useMapStore((s) => s.map.connections);
  const selectedSystemId     = useMapStore((s) => s.selectedSystemId);
  const selectSystem         = useMapStore((s) => s.selectSystem);
  const selectedConnectionId = useMapStore((s) => s.selectedConnectionId);
  const activeMapId          = useMapStore((s) => s.activeMapId);
  // A hovered saved chain wins; otherwise a pinned one (Route Planner).
  const hoverHighlight       = useMapStore((s) => s.routeHighlight);
  const pinnedHighlight      = useMapStore((s) => s.pinnedRouteHighlight);
  const routeHighlight       = hoverHighlight ?? pinnedHighlight;
  const snapToGrid           = useMapStore((s) => s.snapToGrid);
  // Snap's grid drawn as lines (default) or dots on the snap points (Settings).
  const [snapGridStyle]      = useUserSetting<'lines' | 'dots'>('nexum.snapGridStyle', 'lines');
  // Routed links run beside systems, so their labels are lifted above them.
  const [routeLinksOn]       = useUserSetting<boolean>(ROUTE_LINKS_KEY, false);
  const season = useSeason();
  const gridLines            = snapToGrid && snapGridStyle !== 'dots';
  const gridDots             = snapToGrid && !gridLines;
  // The pilot's background colour, grid colour and picture (utils/mapBackground.ts).
  const [bgColorSetting]     = useUserSetting<string>(MAP_BG_COLOR_KEY, MAP_BG_COLOR_DEFAULT);
  const [gridColorSetting]   = useUserSetting<string>(GRID_COLOR_KEY, '');
  const [showGrid]           = useUserSetting<boolean>(SHOW_GRID_KEY, true);
  const bgColor              = safeColor(bgColorSetting, MAP_BG_THEME);
  const gridColor            = safeColor(gridColorSetting,
    gridLines ? GRID_COLOR_AUTO.lines : gridDots ? GRID_COLOR_AUTO.snapDots : GRID_COLOR_AUTO.dots);
  const bgImage              = useMapBgImage();
  const orgBackgrounds       = useOrgBackgrounds();
  const [bgChoice]           = useUserSetting<string>(BG_CHOICE_KEY, BG_CHOICE_DEFAULT);
  const bgImageLayer         = bgImageStyle(bgImage, bgColor,
    shownBackground(bgImage.url, bgChoice, orgBackgrounds.backgrounds));
  const showMinimap          = useMapStore((s) => s.showMinimap);
  const [minimapPosition]    = useMinimapPosition();
  // React Flow's <Controls> usually sits bottom-left. When the user docks
  // the minimap into the same corner, push the zoom buttons to the
  // opposite bottom corner so they don't overlap.
  const controlsPosition     = minimapPosition === 'bottom-left' ? 'bottom-right' : 'bottom-left';
  // Sidebar opens from the right and overlaps anything anchored to the
  // right edge; only the right-side minimap variants need to dodge it.
  const minimapDodgesSidebar = minimapPosition === 'bottom-right' || minimapPosition === 'top-right';
  const easyConnect          = useMapStore((s) => s.easyConnect);
  const mapOptionsOpen       = useMapStore((s) => s.mapOptionsOpen);
  // Room to leave on the right while the sidebar is open: its width, less the
  // strip of it that sits off the canvas.
  // Not a store subscription: a sidebar resize drag would re-render the map on every move.
  const sidebarDodge         = 'calc(var(--map-sidebar-w) - 22px)';
  const edgeStyle            = useMapStore((s) => s.edgeStyle);
  const connectionThickness  = useMapStore((s) => s.connectionThickness);
  const whSigsBySystem       = useMapStore((s) => s.whSigsBySystem);
  const [linkSigIds]         = useUserSetting<boolean>(LINK_SIG_IDS_KEY, true);
  const addConnection        = useMapStore((s) => s.addConnection);
  const addSystem            = useMapStore((s) => s.addSystem);
  const moveSystem           = useMapStore((s) => s.moveSystem);
  useGateJumps();   // publish gate-jump distances from the route origin for per-node hover
  const lockSystem           = useMapStore((s) => s.lockSystem);
  const updateSystem         = useMapStore((s) => s.updateSystem);
  const removeSystem         = useMapStore((s) => s.removeSystem);
  const removeSystems        = useMapStore((s) => s.removeSystems);
  const removeConnection     = useMapStore((s) => s.removeConnection);
  const updateConnection     = useMapStore((s) => s.updateConnection);
  const selectConnection     = useMapStore((s) => s.selectConnection);
  const undo                 = useMapStore((s) => s.undo);
  const autoLayoutPending    = useMapStore((s) => s.autoLayoutPending);
  const clearAutoLayoutPending = useMapStore((s) => s.clearAutoLayoutPending);
  const requestAutoLayout    = useMapStore((s) => s.requestAutoLayout);
  const optimizeConnections  = useMapStore((s) => s.optimizeConnections);
  const compactMode          = useMapStore((s) => s.compactMode);
  const uniformSize          = useMapStore((s) => s.uniformSize);
  const fitViewPending       = useMapStore((s) => s.fitViewPending);
  const clearFitView         = useMapStore((s) => s.clearFitView);
  const centerRequestEveId   = useMapStore((s) => s.centerRequestEveId);
  const centerRequestNodeId  = useMapStore((s) => s.centerRequestNodeId);
  const centerRequestPoint   = useMapStore((s) => s.centerRequestPoint);
  const clearCenterRequest   = useMapStore((s) => s.clearCenterRequest);
  const currentSystemId      = useMapStore((s) => s.currentSystemId);
  const routeOrigin          = useMapStore((s) => s.routeOrigin);
  const setRouteOrigin       = useMapStore((s) => s.setRouteOrigin);
  const routeFromSystem      = useMapStore((s) => s.routeFromSystem);
  const setRouteFromSystem   = useMapStore((s) => s.setRouteFromSystem);
  const requestCenterOnEveSystem = useMapStore((s) => s.requestCenterOnEveSystem);
  const accountLocations     = useAccountLocations();
  // Who's viewing this map and where — read by the bulk-remove sweeps so they
  // never delete a system someone is sitting in.
  const presenceBySystem     = usePresenceStore((s) => s.bySystem);
  const pushUndo            = useMapStore((s) => s.pushUndo);
  const canEdit              = useCanEdit();
  const canEditContent       = useCanEditContent();
  const notesHidden          = useMapNotesStore((s) => s.hidden);
  const { screenToFlowPosition, setViewport, getViewport, getNode, getNodes, getZoom, fitView, setCenter } = useReactFlow();
  // Invert mouse-wheel / trackpad zoom (per-user, cross-device). Off by default.
  const [invertZoom] = useUserSetting<boolean>('nexum.map.invertZoom', false);
  // Re-centre the map on the system you JUMP into, and on the system you
  // manually SELECT — independently toggleable in Map controls. Both default on
  // (current behaviour); users who find the constant re-centring jarring can
  // turn off either.
  const [centerOnJump]   = useUserSetting<boolean>('nexum.map.centerOnJump', true);
  const [centerOnSelect] = useUserSetting<boolean>('nexum.map.centerOnSelect', true);
  // Subscribed so the canvas-painted MiniMap (which can't read CSS vars)
  // re-resolves class colours when the colour-vision mode changes.
  const [colorVision] = useUserSetting<string>('nexum.a11y.colorVision', 'off');

  // Active heatmap. The per-map max (never below the metric's floor) is
  // computed once here and shared via HeatmapContext so each node only divides
  // its own value by it.
  const [heatMetric]    = useUserSetting<HeatMetric>('nexum.map.heatmap', 'none');
  const [heatIntensity] = useUserSetting<number>('nexum.map.heatIntensity', 1);
  const heatKills    = useCurrentHourKills();
  const heatFleet    = useFleet();
  const selfCharId   = useAuth().user?.characterId ?? null;
  // "Watched pilot": where the pilot picked in the Intel panel was seen.
  const [heatPilotRaw] = useUserSetting<WatchedPilot | null>(HEAT_PILOT_KEY, null);
  const [pilotMapFilter] = useUserSetting<string>(MAP_FILTER_KEY, '');
  const heatPilot = sanitiseHeatPilot(heatPilotRaw);
  // ...and, with "mark on map" on, a marker on every system a watched pilot
  // was seen in. One request covers both.
  const [watchedRaw] = useUserSetting<WatchedPilot[]>(WATCH_KEY, []);
  const [markSightings] = useUserSetting<boolean>(HIGHLIGHT_KEY, true);
  // Share-link viewers have no session, so nothing to fetch.
  const shareView = useShareMode().isShareMode;
  // Corp adverts, bottom right (AdBanner). Public installs that opted in only;
  // never on a shared read-only link.
  const adsInfo = useAds(!shareView);
  // Whatever else sits in the bottom-right corner moves up above the banner.
  const adLift = adsInfo ? 72 : 0;
  const watchedIds = shareView || markSightings === false ? [] : sanitiseWatched(watchedRaw).map((p) => p.id);
  const heatPilotId = heatMetric === 'pilot' && heatPilot && !shareView ? heatPilot.id : null;
  const pilotRows = usePilotSightings(heatPilotId != null ? [...watchedIds, heatPilotId] : watchedIds, pilotMapFilter);
  const pilotHeat = useMemo(
    () => (pilotRows && heatPilotId != null ? heatBySystem(pilotRows, heatPilotId) : NO_PILOT_HEAT),
    [pilotRows, heatPilotId],
  );
  const watchedKey = watchedIds.join(',');
  const pilotSights = useMemo(
    () => (pilotRows && watchedKey ? sightsBySystem(pilotRows, new Set(watchedKey.split(',').map(Number))) : NO_PILOT_SIGHTS),
    [pilotRows, watchedKey],
  );
  const heatMax = useMemo(() => {
    if (heatMetric === 'none') return 0;
    let max = 0;
    for (const s of systems) {
      const v = heatValue(heatMetric, s.eveSystemId, heatKills, heatFleet, selfCharId, pilotHeat);
      if (v > max) max = v;
    }
    return heatScale(heatMetric, max);
  }, [heatMetric, systems, heatKills, heatFleet, selfCharId, pilotHeat]);
  const heatmapState = useMemo(
    () => ({ metric: heatMetric, max: heatMax, intensity: heatIntensity, colorVision, pilot: pilotHeat }),
    [heatMetric, heatMax, heatIntensity, colorVision, pilotHeat],
  );

  // Precompute each node's minimap colour once. Resolving it inside the MiniMap's
  // nodeColor callback did a systems.find (O(n)) plus a cssVarToHex
  // (getComputedStyle = forced reflow) PER NODE — re-run every frame the minimap
  // redraws while the viewport pans, which is the pan stutter. Resolve each class
  // once (colorVision drives the --cv-* vars, so recompute when it changes).
  const minimapColorById = useMemo(() => {
    const byClass = new Map<string, string>();
    const byId = new Map<string, string>();
    for (const s of systems) {
      let hex = byClass.get(s.systemClass);
      if (hex === undefined) {
        const color = CLASS_COLORS[s.systemClass];
        hex = color ? cssVarToHex(color) : '#333';
        byClass.set(s.systemClass, hex);
      }
      byId.set(s.id, hex);
    }
    return byId;
  // colorVision is an implicit dep: it drives the --cv-* CSS vars cssVarToHex
  // reads, which eslint can't see — keep it so colours refresh on a mode change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [systems, colorVision]);

  const [pendingPosition, setPendingPosition] = useState<{ x: number; y: number } | null>(null);
  // systemId whose custom-label dialog is open (null = closed).
  const [labelDialogFor, setLabelDialogFor] = useState<string | null>(null);
  const [aliasDialogFor, setAliasDialogFor] = useState<string | null>(null);
  const [contextMenu, setContextMenu]         = useState<CtxMenu | null>(null);
  const connectSourceId  = useMapStore((s) => s.connectSourceId);
  const setConnectSource = useMapStore((s) => s.setConnectSource);
  // Pending "remove orphan systems" sweep, held while the confirm modal is up.
  const [orphanConfirm, setOrphanConfirm]     = useState<{ ids: string[] } | null>(null);
  // The connection key, opened from the zoom controls.
  const keyOpen                               = useMapStore((s) => s.mapKeyOpen);
  const setKeyOpen                            = useMapStore((s) => s.setMapKeyOpen);
  const closeKey                              = useCallback(() => setKeyOpen(false), [setKeyOpen]);
  // Pending "remove systems with no route home" sweep, held while its confirm is up.
  const [strandedConfirm, setStrandedConfirm] = useState<{ ids: string[]; home: string } | null>(null);
  // Gate-adjacent systems per k-space eveSystemId, fetched lazily when a node's
  // context menu opens. 'loading'/'error' are transient states for the submenu.
  const [adjacent, setAdjacent] = useState<Record<number, AdjacentSystem[] | 'loading' | 'error'>>({});

  // Add-and-connect: right-click a system, search for another, and the pick is
  // added (or reused if already mapped) and linked in one step. Holds the source
  // node and the slot the new system would occupy, chosen when the menu item is
  // clicked so the position does not drift while the dialog is open.
  const [connectAdd, setConnectAdd] = useState<{ nodeId: string; position: { x: number; y: number } } | null>(null);
  const [customIntel] = useCustomIntel();
  const wrapperRef = useRef<HTMLDivElement>(null);
  // Shift + drag / double-click on a side dot: move or lock link ends.
  const linkEndDrag = useLinkEndGestures(wrapperRef, canEdit && !shareView);

  // The canvas how-to hint is onboarding: show it only on a visitor's first
  // ever visit, then remember (per-device) that they've seen it and hide it.
  const [showCanvasHint] = useState(() => {
    try { return localStorage.getItem('nexum.seenMapHint') !== '1'; }
    catch { return true; } // private mode / storage blocked: just show it
  });
  useEffect(() => {
    if (showCanvasHint) {
      try { localStorage.setItem('nexum.seenMapHint', '1'); } catch { /* quota / private mode */ }
    }
  }, [showCanvasHint]);

  // Inverted-zoom handler. When on, React Flow's own wheel AND pinch zoom are
  // off (zoomOnScroll / zoomOnPinch = !invertZoom) and we handle both here with
  // the direction flipped, anchored at the cursor, matching d3-zoom's scaling so
  // the feel is unchanged. Covers a mac trackpad pinch too — the browser
  // delivers that as a ctrl+wheel event, so it must NOT be skipped. Non-passive
  // listener so we can preventDefault the page scroll / browser pinch-zoom.
  useEffect(() => {
    if (!invertZoom) return;
    const el = wrapperRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // Match d3-zoom's wheelDelta (incl. its x10 for ctrl/pinch) so the speed
      // is identical to React Flow's native zoom; only the sign is flipped (no
      // negation here) so scroll-up / pinch-out zooms out instead of in.
      const delta  = e.deltaY
        * (e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.002)
        * (e.ctrlKey ? 10 : 1);
      const factor = Math.pow(2, delta);
      const { x, y, zoom } = getViewport();
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * factor));
      if (next === zoom) return;
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      // Keep the flow point under the cursor fixed across the zoom.
      setViewport({
        x: px - ((px - x) / zoom) * next,
        y: py - ((py - y) / zoom) * next,
        zoom: next,
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [invertZoom, getViewport, setViewport]);

  // React Flow's <Controls> buttons read their hover title + aria-label from
  // ariaLabelConfig (merged with the library defaults), so this translates the
  // zoom / fit / lock tooltips without re-implementing the buttons.
  const ariaLabelConfig = useMemo(() => ({
    'controls.ariaLabel':            t('mapControls.panel'),
    'controls.zoomIn.ariaLabel':     t('mapControls.zoomIn'),
    'controls.zoomOut.ariaLabel':    t('mapControls.zoomOut'),
    'controls.fitView.ariaLabel':    t('mapControls.fitView'),
    'controls.interactive.ariaLabel': t('mapControls.interactive'),
  }), [t]);

  // Empty initial — the `systems` effect below replaces this on the next
  // frame with the real node set. Starting empty avoids the dead useMemo that
  // only ever ran once before being overwritten.
  const [nodes, setNodes] = useNodesState<Node>([]);

  // Per-id cache of the last-built node plus the inputs it was built from. The
  // store keeps the SAME `sys` reference for systems that didn't change, so on
  // any single-system edit we can reuse the exact node object for every other
  // system — keeping its `data` reference stable so SystemNode's memo holds and
  // only the one changed node re-renders (instead of all N).
  const nodeCache = useRef<Map<string, {
    sys: MapSystem; selected: boolean; easyConnect: boolean;
    canEdit: boolean; dimmed: boolean; routeHighlighted: boolean; node: Node;
  }>>(new Map());

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      changes.forEach((c) => {
        if (c.type === 'remove') {
          if (!canEdit) return;
          const sys = systems.find((s) => s.id === c.id);
          if (!sys?.locked) removeSystem(c.id);
        }
      });
      setNodes((nds) => applyNodeChanges(changes.filter((c) => c.type !== 'remove'), nds));
    },
    [systems, removeSystem, setNodes, canEdit],
  );

  // While the panel-resize viewport hold (below) is reasserting the old view, a
  // centre would be overwritten on the next frame -- so park it here and let the
  // hold run it as it ends. That's also the right moment: the canvas has taken
  // its new size by then, so the node lands centred above the opened panel.
  const viewportHoldActive = useRef(false);
  const pendingCentre      = useRef<(() => void) | null>(null);

  const centerOnSystem = useCallback((systemId: string, zoomOverride?: number) => {
    const node = getNode(systemId);
    if (!node) return false;

    if (viewportHoldActive.current) {
      pendingCentre.current = () => { centerOnSystem(systemId, zoomOverride); };
      return true;
    }

    const zoom   = zoomOverride ?? getZoom();
    const flowX  = node.position.x + (node.measured?.width  ?? 150) / 2;
    const flowY  = node.position.y + (node.measured?.height ?? 80)  / 2;

    // The canvas (.react-flow, inside the flex:1 .map-canvas) already shrinks to
    // the space ABOVE the bottom dock (.system-panel is a flex-shrink:0 sibling)
    // and right of the left sidebar — so its own box IS the available canvas.
    // Centre within it directly; subtracting the dock height again (as before)
    // double-counted and pushed the node off the top when the dock was tall.
    const rfEl = document.querySelector<HTMLElement>('.react-flow');
    const cW   = rfEl?.offsetWidth  ?? window.innerWidth;
    const cH   = rfEl?.offsetHeight ?? window.innerHeight;

    setViewport(
      {
        x:    cW / 2 - flowX * zoom,
        y:    cH / 2 - flowY * zoom,
        zoom,
      },
      { duration: 300 },
    );
    return true;
  }, [getNode, getZoom, setViewport]);

  // "Centre on me" map-control: recentre on the pilot's current system node
  // (the you-are-here node). Disabled when the pilot isn't in a mapped system.
  const centerOnMe = useCallback(() => {
    if (!currentSystemId) return;
    // Also select the pilot's system so its details open. Selecting opens the
    // bottom panel (which shrinks the canvas), so recentre a frame later — the
    // centre-on-select toggle only recentres when it's on, and this button must
    // always recentre.
    selectSystem(currentSystemId);
    requestAnimationFrame(() => centerOnSystem(currentSystemId));
  }, [currentSystemId, centerOnSystem, selectSystem]);

  // On first load after login, centre the viewport on the pilot's last known
  // system (from /auth/me) if it's present on this map — so you land where you
  // last were, even when offline. Runs once; falls back to the normal fitView
  // when the system isn't on the map.
  const lastKnownSystemId = useAuth().user?.lastKnownSystem?.id ?? null;
  const didInitialCentre = useRef(false);
  useEffect(() => {
    if (didInitialCentre.current || lastKnownSystemId == null || nodes.length === 0) return;
    const target = systems.find((s) => s.eveSystemId === lastKnownSystemId);
    if (!target) { didInitialCentre.current = true; return; } // not on this map
    clearFitView(); // don't let the fit-whole-map effect fight the centre
    const raf = requestAnimationFrame(() => {
      if (centerOnSystem(target.id)) didInitialCentre.current = true;
    });
    return () => cancelAnimationFrame(raf);
  }, [lastKnownSystemId, nodes, systems, centerOnSystem, clearFitView]);

  // Centre + zoom on an explicitly requested system (e.g. clicking the pilot's
  // location in the toolbar). Zooms in if currently zoomed out; no-op when the
  // system isn't on this map. Clears the request either way.
  useEffect(() => {
    if (centerRequestEveId == null) return;
    const target = systems.find((s) => s.eveSystemId === centerRequestEveId);
    const zoom = Math.max(getZoom(), 1.1);
    const raf = requestAnimationFrame(() => {
      if (target) centerOnSystem(target.id, zoom);
      clearCenterRequest();
    });
    return () => cancelAnimationFrame(raf);
  }, [centerRequestEveId, systems, centerOnSystem, getZoom, clearCenterRequest]);

  // Centre + zoom on an explicitly requested map node (e.g. the watchlist
  // "show on map" button). Keyed by node id so it works for custom systems too.
  useEffect(() => {
    if (centerRequestNodeId == null) return;
    const zoom = Math.max(getZoom(), 1.1);
    const raf = requestAnimationFrame(() => {
      centerOnSystem(centerRequestNodeId, zoom);
      clearCenterRequest();
    });
    return () => cancelAnimationFrame(raf);
  }, [centerRequestNodeId, centerOnSystem, getZoom, clearCenterRequest]);

  // Centre on a spot on the map (a map note from the sidebar's list).
  useEffect(() => {
    if (centerRequestPoint == null) return;
    const zoom = Math.max(getZoom(), 1);
    const raf = requestAnimationFrame(() => {
      const rfEl = document.querySelector<HTMLElement>('.react-flow');
      const cW = rfEl?.offsetWidth ?? window.innerWidth;
      const cH = rfEl?.offsetHeight ?? window.innerHeight;
      setViewport({ x: cW / 2 - centerRequestPoint.x * zoom, y: cH / 2 - centerRequestPoint.y * zoom, zoom }, { duration: 300 });
      clearCenterRequest();
    });
    return () => cancelAnimationFrame(raf);
  }, [centerRequestPoint, getZoom, setViewport, clearCenterRequest]);

  // Follow a tracked character: when routing/centring is pinned to another of
  // the account's characters and they jump, update the origin to their new
  // system and re-centre on them. Driven by the account-locations poll.
  useEffect(() => {
    if (!routeOrigin) return;
    const cur = accountLocations.byChar.get(routeOrigin.charId);
    if (cur && cur.eveSystemId !== routeOrigin.eveSystemId) {
      setRouteOrigin({
        charId:        routeOrigin.charId,
        characterName: routeOrigin.characterName,
        eveSystemId:   cur.eveSystemId,
        systemName:    cur.systemName ?? '',
        systemClass:   cur.systemClass,
      });
      requestCenterOnEveSystem(cur.eveSystemId);
    }
  }, [accountLocations, routeOrigin, setRouteOrigin, requestCenterOnEveSystem]);

  // Preserve rubber-band selection when Shift is released before the mouse button.
  // React Flow clears the selection on Shift keyup, so we capture it just before.
  const shiftHeld        = useRef(false);
  // Delete / Backspace removals waiting on the confirm, and whether to ask.
  const [keyDeleteConfirm, setKeyDeleteConfirm] = useState<{ ids: string[]; name: string | null } | null>(null);
  // Systems picked for Export systems (ExportSystemsModal).
  const [exportIds, setExportIds] = useState<string[] | null>(null);
  // The system whose chain number is being set by hand (utils/chainNumber.ts).
  const [chainDialogFor, setChainDialogFor] = useState<string | null>(null);
  const [chainClearIds, setChainClearIds] = useState<string[] | null>(null);
  const [uiLayout] = useUiLayout();
  const chainNumbering = useMapStore((s) => !!s.map.chainNumbering);
  // Where Import systems was opened (ImportSystemsModal), in map coordinates.
  const [importAt, setImportAt] = useState<{ x: number; y: number } | null>(null);
  const [confirmKeyDelete, setConfirmKeyDelete] = useUserSetting<boolean>(CONFIRM_KEY_DELETE_KEY, true);
  const pendingSelection = useRef<string[]>([]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') { shiftHeld.current = true; return; }

      if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        const target = e.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
        e.preventDefault();
        undo().catch(console.error);
        return;
      }

      // Escape abandons a staged "Connect to system" — the map is otherwise
      // waiting for a click the user may no longer want to make.
      if (e.key === 'Escape' && useMapStore.getState().connectSourceId) {
        useMapStore.getState().setConnectSource(null);
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        const target = e.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
        if (!canEdit || keyDeleteConfirm) return;

        // Multi-select: every RF-selected node; else the single-click
        // selection (panel open). Locked systems are never removed.
        const rfSelected = nodes.filter((n) => n.selected).map((n) => n.id);
        const picked = rfSelected.length > 0 ? rfSelected : selectedSystemId ? [selectedSystemId] : [];
        const ids = picked.filter((id) => {
          const sys = systems.find((s) => s.id === id);
          return !!sys && !sys.locked;
        });
        if (ids.length === 0) return;

        // A stray Delete or Backspace is easy to hit, so ask first unless the
        // user has said not to.
        if (!confirmKeyDelete) { removeSystems(ids); return; }
        const only = ids.length === 1 ? systems.find((s) => s.id === ids[0]) : undefined;
        setKeyDeleteConfirm({ ids, name: only ? systemDisplayName(only) : null });
        return;
      }

      if (e.key === 'h' || e.key === 'H') {
        const target = e.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
        const home = systems.find((s) => s.isHome);
        if (home) {
          centerOnSystem(home.id);
        } else {
          toast.info(i18n.t('ctxMenu.noHomeSet'));
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== 'Shift') return;
      shiftHeld.current = false;
      const ids = pendingSelection.current;
      pendingSelection.current = [];
      if (ids.length > 0) {
        // Defer until after React Flow's own keyup handler has cleared the selection
        setTimeout(() => setNodes((ns) => ns.map((n) => ({ ...n, selected: ids.includes(n.id) }))), 0);
      }
    };
    const onBlur = () => { shiftHeld.current = false; };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup',   onKeyUp);
    window.addEventListener('blur',    onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup',   onKeyUp);
      window.removeEventListener('blur',    onBlur);
    };
  }, [nodes, selectedSystemId, systems, undo, setNodes, canEdit, centerOnSystem, confirmKeyDelete, keyDeleteConfirm, removeSystems]);

  const onSelectionChange = useCallback(({ nodes: sel }: { nodes: Node[] }) => {
    if (shiftHeld.current && sel.length > 0) pendingSelection.current = sel.map((n) => n.id);
  }, []);

  useEffect(() => {
    const hl = routeHighlight ? new Set(routeHighlight.systemIds) : null;
    const prevCache = nodeCache.current;
    const nextCache = new Map<string, {
      sys: MapSystem; selected: boolean; easyConnect: boolean;
      canEdit: boolean; dimmed: boolean; routeHighlighted: boolean; node: Node;
    }>();
    const nextNodes = systems.map((s) => {
      const inRoute  = !!hl && hl.has(s.id);
      const dimmed   = !!hl && !inRoute;
      const selected = s.id === selectedSystemId;
      // Reuse the previous node object outright when nothing this node renders
      // from has changed — same `sys` ref (unchanged system) and same derived
      // flags. Reference-identical node -> React Flow skips it entirely.
      const prev = prevCache.get(s.id);
      if (prev && prev.sys === s && prev.selected === selected
          && prev.easyConnect === easyConnect && prev.canEdit === canEdit
          && prev.dimmed === dimmed && prev.routeHighlighted === inRoute) {
        nextCache.set(s.id, prev);
        return prev.node;
      }
      const node = systemToNode(s, selectedSystemId, easyConnect, canEdit, dimmed, inRoute);
      nextCache.set(s.id, { sys: s, selected, easyConnect, canEdit, dimmed, routeHighlighted: inRoute, node });
      return node;
    });
    nodeCache.current = nextCache;
    setNodes(nextNodes);
  }, [systems, selectedSystemId, easyConnect, setNodes, canEdit, routeHighlight]);

  useEffect(() => {
    if (!selectedSystemId) return;
    // Gate by the right toggle: a jump-driven selection (set by location
    // tracking) uses centerOnJump; a manual click uses centerOnSelect. Read the
    // jump flag live so this keys off the selection change.
    const fromJump = useMapStore.getState().selectViaJump;
    if (!(fromJump ? centerOnJump : centerOnSelect)) return;
    // For newly-added nodes React Flow needs one frame to commit the node
    // before getNode can find it.
    if (!centerOnSystem(selectedSystemId)) {
      const raf = requestAnimationFrame(() => centerOnSystem(selectedSystemId));
      return () => cancelAnimationFrame(raf);
    }
  }, [selectedSystemId, centerOnJump, centerOnSelect, centerOnSystem]);

  // Turning compact mode OFF grows every node, which can leave them overlapping.
  // Auto-run the same spread the sidebar button triggers — but only after a
  // beat, so React Flow has re-measured the now-larger nodes (otherwise overlap
  // detection runs on the stale, smaller compact sizes). Edit-only, since spread
  // moves and persists node positions. Fires only on the on→off transition.
  const prevCompact = useRef(compactMode);
  useEffect(() => {
    const was = prevCompact.current;
    prevCompact.current = compactMode;
    if (was && !compactMode && canEdit) {
      const t = setTimeout(() => requestAutoLayout(), 200);
      return () => clearTimeout(t);
    }
  }, [compactMode, canEdit, requestAutoLayout]);

  // A system added while the tab is backgrounded never gets measured (the
  // ResizeObserver is deferred for hidden tabs), so the uniform-size max can't
  // see it. When the tab regains focus everything re-measures and that max can
  // ratchet up — growing every node past the slots they were tiled into and
  // leaving them overlapping. Re-run the (overlap-only, undoable) spread once
  // the re-measure has settled, same as the compact-mode-off handler. No-op
  // when nothing actually overlaps; only matters with uniform size on.
  useEffect(() => {
    if (!uniformSize || !canEdit) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      // Generous delay so re-measurement (and any SSE-reconnect map refetch)
      // has finished before overlap detection runs.
      clearTimeout(timer);
      timer = setTimeout(() => requestAutoLayout(), 700);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [uniformSize, canEdit, requestAutoLayout]);

  useEffect(() => {
    if (!autoLayoutPending) return;
    clearAutoLayoutPending();

    const rfNodes = getNodes();
    if (rfNodes.length < 2) return;

    const items = rfNodes.map((n) => ({
      id: n.id,
      x: n.position.x,
      y: n.position.y,
      // Fallbacks matter: react-flow's measured.{width,height} is set by a
      // ResizeObserver after the node renders. If we hit spread before a
      // node has been measured (or while a re-render has cleared the
      // measurement), the fallback drives overlap detection. A typical
      // SystemNode renders ~170×180 once it has sov logo + statics + sigs,
      // so we err on the generous side — better to space nodes a bit too
      // far apart than to compute a phantom 100px tall box that crashes
      // into a real 180px neighbour.
      w: n.measured?.width  ?? 200,
      h: n.measured?.height ?? 200,
      locked: systems.find((s) => s.id === n.id)?.locked ?? false,
    }));

    // Snap the spread output to the same 20px grid the canvas uses for
    // snapToGrid. Spread is a "tidy this up" action; aligning to the grid
    // after de-overlapping keeps the layout uniform regardless of where
    // the user happened to drop nodes before.
    const SNAP = 20;
    const snap = (v: number) => Math.round(v / SNAP) * SNAP;
    const resolved = resolveOverlaps(items).map((r) => ({
      ...r,
      x: snap(r.x),
      y: snap(r.y),
    }));

    const toMove = resolved.filter((r, i) =>
      Math.abs(r.x - items[i].x) > 0.5 || Math.abs(r.y - items[i].y) > 0.5,
    );
    if (toMove.length === 0) return;

    pushUndo({
      type: 'batch',
      commands: toMove.map((r) => {
        const orig = items.find((it) => it.id === r.id)!;
        return { type: 'move_system' as const, systemId: r.id, prevPosition: { x: orig.x, y: orig.y } };
      }),
    });

    toMove.forEach((r) => moveSystem(r.id, { x: r.x, y: r.y }, { skipUndo: true }));
  }, [autoLayoutPending, clearAutoLayoutPending, getNodes, systems, moveSystem, pushUndo]);

  // Fit/centre the whole map in view on request (region seed, or selecting a
  // map from the list). Defer over two frames so React Flow has committed the
  // incoming map's nodes — on a plain map switch the flag flips before the new
  // nodes mount, so fitting immediately would read a stale/empty node set.
  useEffect(() => {
    if (!fitViewPending) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (getNodes().length > 0) fitView({ padding: 0.08, duration: 400 });
        // Clear only after fitting — clearing up front flips the flag, re-runs
        // this effect, and its cleanup would cancel the rAF before it fires.
        clearFitView();
      });
    });
    return () => { cancelAnimationFrame(raf1); cancelAnimationFrame(raf2); };
  }, [fitViewPending, clearFitView, fitView, getNodes]);

  // Opening a docked panel resizes the canvas, and React Flow re-fits the view
  // to the new size — which yanks the map out from under you the first time you
  // click a system ("the whole map zooms out"). It only bites when the panel
  // OPENS, since clicking a second system while it's already open resizes
  // nothing, which is why it looked intermittent.
  //
  // The zoom the user set is theirs, so hold it across the resize rather than
  // trying to out-argue React Flow's internal re-fit bookkeeping. Captured in a
  // layout effect (before the browser paints the new size) and reasserted for
  // the length of the re-fit animation, so the viewport simply never moves.
  // Keyed on WHICH panel is showing, not merely whether one is. The connection
  // panel and the system panel share a slot and are wildly different heights —
  // a gate's panel is ~44px against a system's ~256px — so swapping between
  // them resizes the map as much as opening one does. A boolean missed that:
  // selecting a link and then a system kept it `true` throughout, the hold
  // never armed, and the map re-fitted to the whole chain. Switching between
  // two systems can resize too, and is covered by the same key.
  const panelKey = `${selectedSystemId ?? ''}|${selectedConnectionId ?? ''}`;
  const prevPanelKey = useRef(panelKey);
  const heldForMapId = useRef(activeMapId);
  useLayoutEffect(() => {
    const mapChanged = heldForMapId.current !== activeMapId;
    heldForMapId.current = activeMapId;
    if (panelKey === prevPanelKey.current) return;
    prevPanelKey.current = panelKey;
    // Switching maps clears the selection, so the panel closes in the same tick
    // — but that map genuinely needs fitting to. Hold only when the panel is the
    // only thing that moved.
    if (mapChanged) return;
    // A fit we asked for ourselves (region seed) must still win.
    if (useMapStore.getState().fitViewPending) return;

    const held = getViewport();
    let frames = 0;
    viewportHoldActive.current = true;
    let raf = requestAnimationFrame(function hold() {
      setViewport(held);
      if (++frames < VIEWPORT_HOLD_FRAMES) { raf = requestAnimationFrame(hold); return; }
      viewportHoldActive.current = false;
      const centre = pendingCentre.current;
      pendingCentre.current = null;
      centre?.();
    });
    return () => {
      cancelAnimationFrame(raf);
      // A newer selection re-arms the hold and inherits any parked centre.
      viewportHoldActive.current = false;
    };
  }, [panelKey, activeMapId, getViewport, setViewport]);

  // Sweep expired EOL connections every minute. A connection is considered
  // expired 4 h + 30 min grace after the user marked it EOL. The 30 min grace
  // gives the "expired" state a chance to be visible before removal.
  useEffect(() => {
    const EXPIRY_MS = (4 * 60 + 30) * 60 * 1000;
    const sweep = () => {
      const now = Date.now();
      for (const c of useMapStore.getState().map.connections) {
        if (!c.eolAt) continue;
        if (now - new Date(c.eolAt).getTime() >= EXPIRY_MS) {
          removeConnection(c.id);
        }
      }
    };
    sweep();
    const id = setInterval(sweep, 60_000);
    return () => clearInterval(id);
  }, [removeConnection]);

  // Live handle re-anchoring while a node is being dragged. The committed
  // sourceHandle/targetHandle only change on drag-stop; these local overrides
  // let the edge visually snap to the optimal handle pair *during* the drag
  // without writing to the store/server on every frame. Keyed by connection
  // id; merged into the edges memo (below) and cleared on drag-stop. Declared
  // here, before the edges memo that reads it, to avoid a TDZ error.
  const [dragHandles, setDragHandles] = useState<
    Map<string, { sourceHandle: string; targetHandle: string }>
  >(new Map());

  // Hovered system: while set, every connection touching it is highlighted so
  // its links can be traced through overlapping edges. Cleared on mouse-out.
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  // A lit link -- its line and its labels -- is raised above the systems, so
  // it can come between the pointer and the hovered system. The browser then
  // says the pointer left the system; unlit, the link drops back under, the
  // pointer is on the system again, it lights, and so on: a flicker. So the
  // hover ends only once the pointer is really off the system (its box, a
  // little padded for the side dots) and off its own links.
  const hoverWatch = useRef<(() => void) | null>(null);
  const onNodeMouseEnter = useCallback((_: React.MouseEvent, node: Node) => {
    hoverWatch.current?.();
    setHoveredNodeId(node.id);
  }, []);
  const onNodeMouseLeave = useCallback((e: React.MouseEvent, node: Node) => {
    const stillOn = (x: number, y: number, under: Element | null) => {
      const r = document.querySelector(`.react-flow__node[data-id="${CSS.escape(node.id)}"]`)?.getBoundingClientRect();
      const PAD = 8;
      if (r && x >= r.left - PAD && x <= r.right + PAD && y >= r.top - PAD && y <= r.bottom + PAD) return true;
      const id = under?.closest?.('.react-flow__edge')?.getAttribute('data-id');
      const c = id ? useMapStore.getState().map.connections.find((k) => k.id === id) : undefined;
      return !!c && (c.sourceId === node.id || c.targetId === node.id);
    };
    hoverWatch.current?.();
    if (!stillOn(e.clientX, e.clientY, e.relatedTarget as Element | null)) { setHoveredNodeId(null); return; }
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', off);
      hoverWatch.current = null;
    };
    const off = () => { stop(); setHoveredNodeId((h) => (h === node.id ? null : h)); };
    const onMove = (ev: PointerEvent) => {
      if (!stillOn(ev.clientX, ev.clientY, document.elementFromPoint(ev.clientX, ev.clientY))) off();
    };
    window.addEventListener('pointermove', onMove);
    document.documentElement.addEventListener('pointerleave', off);
    hoverWatch.current = stop;
  }, []);
  useEffect(() => () => hoverWatch.current?.(), []);

  // Precomputed at drag-start so each drag frame doesn't re-scan every
  // connection and rebuild a position Map of every system: connections touching
  // a moved node never change during a drag, and neither do the non-moved
  // systems' positions.
  const dragConns   = useRef<typeof connections>([]);
  const dragBasePos = useRef<Map<string, { x: number; y: number }>>(new Map());
  const onNodeDragStart = useCallback(
    (_: React.MouseEvent, _node: Node, movedNodes: Node[]) => {
      if (!canEdit) return;
      const movedIds = new Set(movedNodes.map((n) => n.id));
      dragConns.current = connections.filter(
        (c) => movedIds.has(c.sourceId) || movedIds.has(c.targetId),
      );
      dragBasePos.current = new Map(systems.map((s) => [s.id, s.position]));
    },
    [canEdit, connections, systems],
  );

  // System names for the link sig IDs, rebuilt only when a name changes rather
  // than on every drag frame, which would re-render every edge.
  const namesKey = systems.map((x) => `${x.id}:${x.name}`).join('|');
  const systemNames = useMemo(
    () => new Map(namesKey ? namesKey.split('|').map((e) => {
      const i = e.indexOf(':');
      return [e.slice(0, i), { name: e.slice(i + 1) }] as const;
    }) : []),
    [namesKey],
  );

  // Base edges — everything EXCEPT the mouse-hover highlight. Kept off the
  // hover state so moving the mouse across nodes doesn't rebuild all E edge
  // objects (which would re-render every ConnectionEdge). `highlighted` here
  // reflects only the route-chain highlight; the transient hover highlight is
  // layered on below, touching just the edges under the cursor.
  // Systems faded out by the J/K-space view, as a string: the edges below
  // depend on this, not on the systems themselves, so a system change that
  // doesn't touch the view (a move, a rename, an activity bump) no longer
  // rebuilds every link on the map.
  const outOfViewKey = useMemo(
    () => (spaceView === 'all' ? ''
      : systems.filter((s) => !inSpaceView(s.systemClass, spaceView)).map((s) => s.id).sort().join(',')),
    [systems, spaceView],
  );

  const baseEdges = useMemo(
    () => {
      // Group connections by unordered system pair so multiples between the
      // same two systems can be fanned apart (parallelIndex / parallelCount)
      // instead of stacking on one line.
      const pairGroups = new Map<string, string[]>();
      for (const c of connections) {
        const key = c.sourceId < c.targetId ? `${c.sourceId}|${c.targetId}` : `${c.targetId}|${c.sourceId}`;
        const g = pairGroups.get(key);
        if (g) g.push(c.id);
        else pairGroups.set(key, [c.id]);
      }
      // While a saved chain is hovered, dim every edge that isn't on its route.
      const routeConns = routeHighlight ? new Set(routeHighlight.connectionIds) : null;
      // J-space / K-space view: a link fades when both its ends do.
      const outOfView = spaceView === 'all' ? null : new Set(outOfViewKey ? outOfViewKey.split(',') : []);
      return connections.map((c) => {
        const ov = dragHandles.get(c.id);
        const key = c.sourceId < c.targetId ? `${c.sourceId}|${c.targetId}` : `${c.targetId}|${c.sourceId}`;
        const group = pairGroups.get(key)!;
        const inRoute = !!routeConns && routeConns.has(c.id);
        const dimmed = !!routeConns && !inRoute;
        const spaceOut = (!!outOfView && outOfView.has(c.sourceId) && outOfView.has(c.targetId))
          || (!!shipReach && shipReach.blocked.has(c.id));
        return {
          id: c.id,
          source: c.sourceId,
          target: c.targetId,
          sourceHandle: ov?.sourceHandle ?? c.sourceHandle ?? undefined,
          targetHandle: ov?.targetHandle ?? c.targetHandle ?? undefined,
          type: 'connection',
          // Lift highlighted edges above the rest so the traced link sits on top.
          zIndex: c.id === selectedConnectionId ? 11 : inRoute ? 10 : 0,
          data: {
            ...c, edgeStyle, connectionThickness, highlighted: inRoute, dimmed, spaceOut,
            parallelIndex: group.indexOf(c.id), parallelCount: group.length,
            endSigs: linkSigIds ? linkEndSigs(c, systemNames, whSigsBySystem) : null,
          } as unknown as Record<string, unknown>,
          selected: c.id === selectedConnectionId,
        };
      });
    },
    [connections, systemNames, whSigsBySystem, linkSigIds, selectedConnectionId, edgeStyle, connectionThickness, dragHandles, routeHighlight, spaceView, outOfViewKey, shipReach],
  );

  // Layer the hover highlight on top of the base edges. Only edges touching the
  // hovered node are rebuilt; every other edge keeps its exact object reference
  // so ConnectionEdge's memo holds. Hover-only: a *selected* system would keep
  // its links lit permanently (reads as a stuck hover), so highlight follows
  // the mouse. When nothing is hovered this returns baseEdges unchanged.
  const edges = useMemo(() => {
    if (hoveredNodeId == null) return baseEdges;
    return baseEdges.map((e) => {
      if (e.source !== hoveredNodeId && e.target !== hoveredNodeId) return e;
      const data = e.data as { highlighted?: boolean };
      if (data.highlighted) return e; // already lit by the route chain
      return { ...e, zIndex: 10, data: { ...e.data, highlighted: true } };
    });
  }, [baseEdges, hoveredNodeId]);

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      changes.forEach((change) => {
        if (change.type === 'remove' && canEdit) removeConnection(change.id);
      });
    },
    [removeConnection, canEdit],
  );

  const onConnect = useCallback(
    (params: Connection) => {
      if (!canEdit) return;
      if (!params.source || !params.target) return;
      // Always route the edge through the optimal handle pair based on the
      // two nodes' current positions, regardless of which handles the user
      // dragged from. Falls back to whatever ReactFlow handed us if either
      // node is missing from the store (shouldn't happen).
      const src = systems.find((s) => s.id === params.source);
      const tgt = systems.find((s) => s.id === params.target);
      if (src && tgt) {
        const { sourceHandle, targetHandle } = pickHandles(src.position, tgt.position);
        addConnection(params.source, params.target, sourceHandle, targetHandle);
        return;
      }
      const EASY = new Set(['easy-source', 'easy-target']);
      const srcH = params.sourceHandle && !EASY.has(params.sourceHandle) ? params.sourceHandle : null;
      const tgtH = params.targetHandle && !EASY.has(params.targetHandle) ? params.targetHandle : null;
      addConnection(params.source, params.target, srcH, tgtH);
    },
    [addConnection, canEdit, systems],
  );

  const onNodeDrag = useCallback(
    (_: React.MouseEvent, _node: Node, movedNodes: Node[]) => {
      if (!canEdit) return;
      // Only the moved nodes' live positions override the drag-start snapshot;
      // every other endpoint is read straight from dragBasePos.
      const moved = new Map(movedNodes.map((n) => [n.id, n.position]));
      const posOf = (id: string) => moved.get(id) ?? dragBasePos.current.get(id);
      const flowerDir = flowerDirection(useMapStore.getState().map);
      const sideLocks = sideLocksOf(useMapStore.getState().map.systems);

      setDragHandles((prev) => {
        let next = prev;
        for (const conn of dragConns.current) {
          const src = posOf(conn.sourceId);
          const tgt = posOf(conn.targetId);
          if (!src || !tgt) continue;
          const { sourceHandle, targetHandle } = routeHandles(conn, src, tgt, flowerDir, sideLocks);
          const cur = next.get(conn.id);
          if (!cur || cur.sourceHandle !== sourceHandle || cur.targetHandle !== targetHandle) {
            if (next === prev) next = new Map(prev);
            next.set(conn.id, { sourceHandle, targetHandle });
          }
        }
        // Returning the same reference when nothing flipped avoids a re-render,
        // so this only costs a render when a handle actually changes side.
        return next;
      });
    },
    [canEdit],
  );

  const onNodeDragStop = useCallback(
    (_: React.MouseEvent, _node: Node, movedNodes: Node[]) => {
      if (!canEdit) return;
      movedNodes.forEach((n) => moveSystem(n.id, n.position));

      // Reuse the drag-start snapshot (store hasn't committed the move yet),
      // overriding only the just-dragged positions.
      const moved = new Map(movedNodes.map((n) => [n.id, n.position]));

      // "Push systems apart": anything the drop landed on is moved clear. The
      // dropped systems and locked ones stay put. Their links re-route below
      // along with the dragged ones'.
      const pushed = new Set<string>();
      if (readUserSetting<boolean>(PUSH_APART_KEY, false)) {
        const lockedIds = new Set(useMapStore.getState().map.systems.filter((s) => s.locked).map((s) => s.id));
        const boxes = getNodes().map((n) => {
          const p = moved.get(n.id) ?? n.position;
          return {
            id: n.id, x: p.x, y: p.y,
            w: n.measured?.width ?? n.width ?? 200, h: n.measured?.height ?? n.height ?? 100,
            fixed: moved.has(n.id) || lockedIds.has(n.id),
          };
        });
        for (const [id, pos] of resolveCollisions(boxes, { margin: 20, grid: useMapStore.getState().snapToGrid ? 20 : 0 })) {
          moveSystem(id, pos);
          moved.set(id, pos);
          pushed.add(id);
        }
      }
      const linksToCheck = pushed.size === 0 ? dragConns.current : [
        ...dragConns.current,
        ...useMapStore.getState().map.connections.filter((c) =>
          (pushed.has(c.sourceId) || pushed.has(c.targetId)) && !dragConns.current.some((d) => d.id === c.id)),
      ];
      const posOf = (id: string) => moved.get(id) ?? dragBasePos.current.get(id);
      const flowerDir = flowerDirection(useMapStore.getState().map);
      const sideLocks = sideLocksOf(useMapStore.getState().map.systems);

      for (const conn of linksToCheck) {
        const src = posOf(conn.sourceId);
        const tgt = posOf(conn.targetId);
        if (!src || !tgt) continue;
        const { sourceHandle, targetHandle } = routeHandles(conn, src, tgt, flowerDir, sideLocks);
        if (conn.sourceHandle !== sourceHandle || conn.targetHandle !== targetHandle) {
          updateConnection(conn.id, { sourceHandle, targetHandle });
        }
      }
      // The committed handles now match what the live override was showing, so
      // drop the overrides (no flicker — the store write above is synchronous).
      setDragHandles((prev) => (prev.size ? new Map() : prev));
    },
    [moveSystem, updateConnection, canEdit, getNodes],
  );

  const nodeCtxFired = useRef(false);

  const { isShareMode } = useShareMode();

  const onNodeContextMenu = useCallback(
    (e: React.MouseEvent, node: Node) => {
      // Share-mode guests have nothing to do via the context menu — every
      // item in there is an edit action. Let the browser's native menu
      // through instead of intercepting.
      if (isShareMode) return;
      e.preventDefault();
      e.stopPropagation();
      nodeCtxFired.current = true;
      setTimeout(() => { nodeCtxFired.current = false; }, 0);
      const selectedNodeIds = nodes.filter((n) => n.selected).map((n) => n.id);
      setContextMenu({ screenX: e.clientX, screenY: e.clientY, flowX: 0, flowY: 0, nodeId: node.id, selectedNodeIds });

      // Prefetch k-space stargate neighbours for the "Add adjacent" submenu
      // (edit-only, once per system for the session).
      const sys = systems.find((s) => s.id === node.id);
      const eveId = sys?.eveSystemId ?? null;
      if (canEdit && eveId != null && KSPACE_CLASSES.has(sys!.systemClass) && adjacent[eveId] === undefined) {
        setAdjacent((m) => ({ ...m, [eveId]: 'loading' }));
        api<AdjacentSystem[]>(`/api/systems/${eveId}/adjacent`)
          .then((rows) => setAdjacent((m) => ({ ...m, [eveId]: rows })))
          .catch(() => setAdjacent((m) => ({ ...m, [eveId]: 'error' })));
      }
    },
    [nodes, isShareMode, systems, canEdit, adjacent],
  );

  // ── Copy and paste systems between maps (utils/mapClipboard.ts) ──────────
  const copySelectedSystems = useCallback((ids: string[]) => {
    if (!activeMapId || ids.length === 0) return;
    copySystems(activeMapId, ids)
      .then((n) => toast.success(i18n.t('ctxMenu.copiedSystems', { count: n })))
      .catch(() => toast.error(i18n.t('ctxMenu.copySystemsFailed')));
  }, [activeMapId]);

  const pasteClip = useCallback((clip: Record<string, unknown>, anchor: { x: number; y: number } | null) => {
    const mapId = activeMapId;
    if (!mapId) return;
    if (!canEdit) { toast.error(i18n.t('ctxMenu.pasteSystemsNoRights')); return; }
    pasteSystems(mapId, clip, anchor)
      .then(async (r) => {
        if (r.systems + r.connections + r.signatures + r.anomalies + r.structures === 0) {
          toast.info(i18n.t('ctxMenu.pastedNothing'));
          return;
        }
        toast.success(i18n.t('ctxMenu.pastedSystems', {
          systems: r.systems, connections: r.connections, signatures: r.signatures,
        }));
        await reloadAfterPaste(mapId);
        // Nodes are placed by their top-left corner; aim at the middle.
        if (r.focus) setCenter(r.focus.x + 100, r.focus.y + 40, { zoom: getZoom(), duration: 300 });
      })
      .catch(() => toast.error(i18n.t('ctxMenu.pasteSystemsFailed')));
  }, [activeMapId, canEdit, setCenter, getZoom]);

  // The middle of what's on screen, in map coordinates: where a Ctrl+V lands.
  const viewCentre = useCallback(() => {
    const r = wrapperRef.current?.getBoundingClientRect();
    return r ? screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) : null;
  }, [screenToFlowPosition]);

  // Ctrl+C with systems selected copies them; Ctrl+V of a copy pastes it. Both
  // leave text fields, and Ctrl+C with text selected, alone.
  useEffect(() => {
    if (isShareMode) return;
    const typing = (el: EventTarget | null) => {
      const t = el as HTMLElement | null;
      return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || (e.key !== 'c' && e.key !== 'C')) return;
      if (typing(e.target) || (window.getSelection()?.toString() ?? '') !== '') return;
      const ids = nodes.filter((n) => n.selected).map((n) => n.id);
      if (ids.length === 0) return;
      e.preventDefault();
      copySelectedSystems(ids);
    };
    const onPaste = (e: ClipboardEvent) => {
      if (typing(e.target)) return;
      const clip = parseClip(e.clipboardData?.getData('text') ?? '');
      if (!clip) return;
      e.preventDefault();
      pasteClip(clip, viewCentre());
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('paste', onPaste);
    };
  }, [isShareMode, nodes, copySelectedSystems, pasteClip, viewCentre]);

  // The pane menu's Paste reads the clipboard itself; a browser that won't
  // allow that is told to press Ctrl+V instead.
  const pasteFromMenu = useCallback((anchor: { x: number; y: number }) => {
    const read = navigator.clipboard?.readText;
    if (!read) { toast.info(i18n.t('ctxMenu.pasteUseKeys')); return; }
    navigator.clipboard.readText()
      .then((text) => {
        const clip = parseClip(text);
        if (clip) pasteClip(clip, anchor);
        else toast.info(i18n.t('ctxMenu.pasteNoSystems'));
      })
      .catch(() => toast.info(i18n.t('ctxMenu.pasteUseKeys')));
  }, [pasteClip]);

  const onPaneContextMenu = useCallback(
    (e: React.MouseEvent | MouseEvent) => {
      if (isShareMode) return;
      if (nodeCtxFired.current) return;
      e.preventDefault();
      const flow = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      setContextMenu({ screenX: e.clientX, screenY: e.clientY, flowX: flow.x, flowY: flow.y });
    },
    [screenToFlowPosition, isShareMode],
  );

  const onSelectionContextMenu = useCallback(
    (e: React.MouseEvent, selectedNodes: Node[]) => {
      if (isShareMode) return;
      e.preventDefault();
      e.stopPropagation();
      nodeCtxFired.current = true;
      setTimeout(() => { nodeCtxFired.current = false; }, 0);
      const selectedNodeIds = selectedNodes.map((n) => n.id);
      // Use the first node as the "primary" so single-node items still work
      setContextMenu({ screenX: e.clientX, screenY: e.clientY, flowX: 0, flowY: 0, nodeId: selectedNodeIds[0], selectedNodeIds });
    },
    [isShareMode],
  );

  const onEdgeContextMenu = useCallback(
    (e: React.MouseEvent, edge: Edge) => {
      // Share viewers have nothing to do here — every connection action
      // (set type, set mass/time status, delete) is an edit. Skip the
      // intercept so the browser's native menu fires instead.
      if (isShareMode) return;
      e.preventDefault();
      e.stopPropagation();
      // Warm this pair's stargate neighbours so the jump-type submenu can tell a
      // real gate from an impossible one. Fire-and-forget and cached — if it
      // hasn't landed by the time the menu renders, the option stays enabled and
      // the server rejects it instead.
      const conn = connections.find((c) => c.id === edge.id);
      const srcEve = systems.find((x) => x.id === conn?.sourceId)?.eveSystemId;
      if (srcEve != null) prefetchStargateNeighbors(srcEve);
      setContextMenu({ screenX: e.clientX, screenY: e.clientY, flowX: 0, flowY: 0, edgeId: edge.id, openedAt: Date.now() });
    },
    [isShareMode, connections, systems],
  );

  // Click on the SVG edge path itself (the curve) selects the connection so
  // the bottom ConnectionPanel opens — same effect as clicking the label chip.
  const onEdgeClick = useCallback(
    (_: React.MouseEvent, edge: Edge) => {
      selectConnection(edge.id);
    },
    [selectConnection],
  );

  // Second half of "Connect to system": with a source staged, the next node
  // clicked is the target. Same handle-picking as a dragged connection, so the
  // two routes produce identical edges. Clicking the source again cancels —
  // a system can't connect to itself, and that's the nearest gesture to "oops".
  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      if (!connectSourceId) return;
      if (node.id === connectSourceId) { setConnectSource(null); return; }
      const src = systems.find((s) => s.id === connectSourceId);
      const tgt = systems.find((s) => s.id === node.id);
      if (src && tgt) {
        const { sourceHandle, targetHandle } = pickHandles(src.position, tgt.position);
        addConnection(src.id, tgt.id, sourceHandle, targetHandle);
        toast.success(i18n.t('ctxMenu.connectToDone', {
          from: systemDisplayName(src), to: systemDisplayName(tgt),
        }));
      }
      setConnectSource(null);
    },
    [connectSourceId, setConnectSource, systems, addConnection],
  );

  // Clicking empty space abandons a staged connect as well as closing the menu.
  const onPaneClick = useCallback(() => {
    setContextMenu(null);
    setConnectSource(null);
  }, [setConnectSource]);

  // "Send to characters…" sits under the waypoint items, only for an account
  // with more than one character.
  const hasAlts = accountLocations.byChar.size > 0;
  const sendToItem = (eveSystemId: number, name: string) => (hasAlts ? [{
    label: t('waypoint.sendTo'),
    icon: <UsersThreeIcon size={16} weight="regular" color="#5a9af8" />,
    action: () => useSendToStore.getState().open(eveSystemId, name),
  }] : []);
  // Intel on the system, from its killmails: open to anyone who can see it.
  const systemIntelItem = (eveSystemId: number, name: string) => [{
    label: t('intel.open'),
    icon: <CrosshairIcon size={16} weight="regular" color="#e05a5a" />,
    action: () => useIntelStore.getState().open(eveSystemId, name),
  }];

  // Map notes and drawings, on the empty-map menu (MapNotesLayer). Content,
  // not layout: offered to anyone who can write the map's content.
  const notesItems = (fx: number, fy: number): ContextMenuItem[] => {
    const add = (kind: 'note' | 'area' | 'arrow') => () => {
      useMapNotesStore.getState().setHidden(false);
      useMapNotesStore.getState().add(kind, Math.round(fx), Math.round(fy), null);
    };
    const toggle: ContextMenuItem = {
      label: notesHidden ? t('mapNotes.show') : t('mapNotes.hide'),
      icon: <EyeIcon size={16} weight="regular" />,
      action: () => useMapNotesStore.getState().setHidden(!notesHidden),
    };
    if (!canEditContent || isShareMode) return [toggle];
    return [{
      label: t('mapNotes.draw'),
      icon: <PencilSimpleIcon size={16} weight="regular" color="#e8c547" />,
      submenu: [
        { label: t('mapNotes.addNote'), icon: <NoteIcon size={16} weight="regular" color="#e8c547" />, action: add('note') },
        { label: t('mapNotes.addArea'), icon: <SelectionIcon size={16} weight="regular" color="#5a9af8" />, action: add('area') },
        { label: t('mapNotes.addArrow'), icon: <ArrowRightIcon size={16} weight="regular" color="#e25a5a" />, action: add('arrow') },
      ],
    }, toggle];
  };

  const ctxItems = (() => {
    if (!contextMenu) return [];

    // "Copy systems": the selection if the menu was opened on it, else the one
    // system clicked. Read access is enough, so it's offered either way.
    const copyIds = contextMenu.selectedNodeIds?.length ? contextMenu.selectedNodeIds
      : contextMenu.nodeId ? [contextMenu.nodeId] : [];
    const copySystemsItem: ContextMenuItem[] = copyIds.length && !contextMenu.edgeId ? [{
      label: t('ctxMenu.copySystems', { count: copyIds.length }),
      icon: <CopyIcon size={16} weight="regular" />,
      action: () => copySelectedSystems(copyIds),
    }, {
      label: t('ctxMenu.exportSystems', { count: copyIds.length }),
      icon: <DownloadSimpleIcon size={16} weight="regular" />,
      action: () => setExportIds(copyIds),
    }] : [];

    // Without topology permission, hide every menu item that would mutate
    // systems or connections. Edges have no read-safe actions, so the menu
    // collapses entirely; nodes keep only the EVE waypoint actions.
    if (!canEdit) {
      if (contextMenu.edgeId) return [];
      if (contextMenu.nodeId) {
        const sys = systems.find((s) => s.id === contextMenu.nodeId);
        if (!sys?.eveSystemId) return [];
        return [
          {
            label: t('waypoint.setDestination'),
            icon: <MapPinSimpleIcon size={16} weight="regular" color="#3ddc84" />,
            action: () => { setDestination(sys.eveSystemId!, sys.name).catch(() => {}); },
          },
          {
            label: t('waypoint.addWaypoint'),
            icon: <PathIcon size={16} weight="regular" color="#5a9af8" />,
            action: () => { addWaypoint(sys.eveSystemId!, sys.name).catch(() => {}); },
          },
          ...copySystemsItem,
          ...sendToItem(sys.eveSystemId, sys.name),
          ...systemIntelItem(sys.eveSystemId, sys.name),
          {
            label: t('ctxMenu.jumpRangeFrom'),
            icon: <MapPinSimpleIcon size={16} weight="regular" color="#b57bff" />,
            action: () => useJumpRangeStore.getState().setStaging(sys.eveSystemId!, sys.name),
          },
          // Only while the overlay is active, on any system, so the dimming can be
          // cleared without opening the Jump Range pane.
          ...(useJumpRangeStore.getState().stagingId != null ? [{
            label: t('ctxMenu.jumpRangeClear'),
            icon: <XIcon size={16} weight="regular" color="#b57bff" />,
            action: () => useJumpRangeStore.getState().setStaging(null),
          }] : []),
        ];
      }
      // Pane menu — only "Select All" survives, and map notes for those who
      // can write content.
      return [
        {
          label: t('ctxMenu.selectAll'),
          icon: <SelectionAllIcon size={16} weight="regular" />,
          action: () => setNodes((ns) => ns.map((n) => ({ ...n, selected: true }))),
          disabled: nodes.length === 0,
        },
        { separator: true as const },
        ...notesItems(contextMenu.flowX, contextMenu.flowY),
      ];
    }

    if (contextMenu.edgeId) {
      const conn = connections.find((c) => c.id === contextMenu.edgeId);
      const connType    = conn?.connectionType ?? 'standard';
      // Jump types the SDE rules out for this pair, greyed rather than offered
      // and rejected by the server: a stargate needs actual stargate
      // neighbours, and an Ansiblex / cyno can't touch wormhole space.
      // Conservative on both counts — an unresolved endpoint, or neighbours not
      // in the client cache yet, leaves the option enabled and the server has
      // the final say.
      const edgeSrc = systems.find((x) => x.id === conn?.sourceId);
      const edgeTgt = systems.find((x) => x.id === conn?.targetId);
      const jspace = (c?: SystemClass) => c !== undefined && c !== 'unknown'
        && !['HS', 'LS', 'NS', 'Pochven'].includes(c);
      const touchesJspace = jspace(edgeSrc?.systemClass as SystemClass | undefined)
        || jspace(edgeTgt?.systemClass as SystemClass | undefined);
      const noGate = touchesJspace || (
        edgeSrc?.eveSystemId != null && edgeTgt?.eveSystemId != null
        && isDefiniteWormholeHop(edgeSrc.eveSystemId, edgeTgt.eveSystemId)
      );
      // Stargate neighbours are joined by their gate, never an Ansiblex. And a
      // real stargate can be neither removed nor retyped.
      const gateNeighbours = edgeSrc?.eveSystemId != null && edgeTgt?.eveSystemId != null
        && isKnownStargateAdjacent(edgeSrc.eveSystemId, edgeTgt.eveSystemId);
      const lockedGate = isProtectedGate(conn, { systems });
      const lockedTip = lockedGate ? t('connPanel.gateProtected') : undefined;
      const timeStatus  = conn?.timeStatus  ?? 'fresh';
      const massStatus  = conn?.massStatus  ?? 'stable';
      const eid = contextMenu.edgeId;
      const linkLocked = !!conn && (conn.sourceHandleLocked || conn.targetHandleLocked);
      // A real stargate can't be changed, so its menu is only the greyed
      // Disconnect and the reason.
      if (lockedGate) return [{
        label: t('ctxMenu.disconnect'),
        icon: <XIcon size={16} weight="regular" color="#e25a5a" />,
        disabled: true,
        tooltip: lockedTip,
      }];
      return [
        // One-click: keep the link's ends on their sides, and disconnect, as
        // on the system menu's strip.
        { strip: [
          linkLocked
            ? { label: t('linkLocks.unlockLink'), icon: <LockIcon size={16} weight="regular" color="#f5c518" />, active: true, action: () => setLinkLocked(eid, false) }
            : { label: t('linkLocks.lockLink'), icon: <LockIcon size={16} weight="regular" color="#f5c518" />, tooltip: t('linkLocks.hint'), action: () => setLinkLocked(eid, true) },
          { label: t('ctxMenu.disconnect'), icon: <XIcon size={16} weight="regular" color="#e25a5a" />, danger: true, action: () => removeConnection(eid) },
        ] },
        // Lifetime and mass only mean anything on a wormhole, so a gate /
        // Ansiblex / cyno link doesn't offer them.
        {
          label: t('ctxMenu.jumpType'),
          icon: <LinkSimpleIcon size={16} weight="regular" color="#5a9af8" />,
          submenu: [
            {
              label: t('ctxMenu.jumpWormhole'),
              checked: connType === 'standard',
              disabled: lockedGate,
              tooltip: lockedTip,
              action: () => updateConnection(eid, { connectionType: 'standard' }),
            },
            {
              label: t('ctxMenu.jumpStargate'),
              checked: connType === 'gate',
              disabled: noGate && connType !== 'gate',
              action: () => updateConnection(eid, { connectionType: 'gate' }),
            },
            {
              label: t('ctxMenu.jumpAnsiblex'),
              checked: connType === 'jumpgate',
              disabled: lockedGate || ((touchesJspace || gateNeighbours) && connType !== 'jumpgate'),
              tooltip: lockedTip,
              action: () => updateConnection(eid, { connectionType: 'jumpgate' }),
            },
            {
              label: t('ctxMenu.jumpCyno'),
              checked: connType === 'cyno',
              disabled: lockedGate || (touchesJspace && connType !== 'cyno'),
              tooltip: lockedTip,
              action: () => updateConnection(eid, { connectionType: 'cyno' }),
            },
          ],
        },
        ...(connType !== 'standard' ? [] : [
        {
          label: t('ctxMenu.whLifetime'),
          icon: <HourglassIcon size={16} weight="regular" color="#4dd9ac" />,
          submenu: (() => {
            // The checked row is the SAME live bucket the edge label shows, so the
            // menu never drifts from the label. Derived from the hole's effective
            // expiry as of when the menu opened (openedAt) — calling Date.now()
            // while building the items trips the react-compiler purity rule. When
            // the lifetime is unknown (untyped) fall back to the stored category.
            const openedAt = contextMenu.openedAt ?? 0;
            const expiryMs = conn ? effectiveExpiryMs(conn, whTypes) : null;
            const current: TimeBucket =
              expiryMs != null && openedAt ? lifeBucket(expiryMs - openedAt)
              : timeStatus === 'lessThan24h' ? 'lessThan24h'
              : (timeStatus === 'lessThan4h' || timeStatus === 'eol') ? 'lessThan4h'
              : timeStatus === 'lessThan1h' ? 'lessThan1h'
              : timeStatus === 'expired' ? 'expired'
              : 'fresh';
            // Date.now() only inside the action closures — calling it while
            // building the items trips the react-compiler "impure in render" rule.
            const expiresIn = (hrs: number) =>
              new Date(Date.now() + hrs * 3_600_000).toISOString();
            // "Fresh" carries the hole's max lifetime when we know it: the type's
            // charted life, or the 48h ceiling for a bare K162 (reverse side,
            // forward type unidentified). Only an untyped connection has none.
            const lifeHrs = knownMaxLifeHours({ type: conn?.type ?? null }, whTypes) ?? undefined;
            // Fresh = more than a day of life left, only reachable by a >24h hole.
            // Hide it for a known 24h/16h hole (it opens straight into "< 1 day");
            // keep it when the life is unknown (K162/untyped) since we can't rule
            // it out. Setting it clears any legacy eol_at so the override wins.
            const showFresh = !lifeHrs || lifeHrs > 24;
            const rows: { label: string; checked: boolean; action: () => void }[] = [];
            if (showFresh) rows.push({
              label: lifeHrs ? t('ctxMenu.lifeFreshMax', { hours: lifeHrs }) : t('ctxMenu.lifeFresh'),
              checked: current === 'fresh',
              action: () => updateConnection(eid, {
                timeStatus: 'fresh', eolAt: null,
                lifetimeExpiresAt: lifeHrs ? expiresIn(lifeHrs) : null,
              }),
            });
            rows.push(
              {
                label: t('ctxMenu.life1d'),
                checked: current === 'lessThan24h',
                action: () => updateConnection(eid, { timeStatus: 'lessThan24h', eolAt: null, lifetimeExpiresAt: expiresIn(24) }),
              },
              {
                label: t('ctxMenu.life4h'),
                checked: current === 'lessThan4h',
                action: () => updateConnection(eid, { timeStatus: 'lessThan4h', eolAt: null, lifetimeExpiresAt: expiresIn(4) }),
              },
              {
                label: t('ctxMenu.life1h'),
                checked: current === 'lessThan1h',
                action: () => updateConnection(eid, { timeStatus: 'lessThan1h', eolAt: null, lifetimeExpiresAt: expiresIn(1) }),
              },
              {
                label: t('ctxMenu.lifeExpired'),
                checked: current === 'expired',
                action: () => updateConnection(eid, { timeStatus: 'expired', eolAt: null, lifetimeExpiresAt: expiresIn(0) }),
              },
            );
            return rows;
          })(),
        },
        {
          label: t('ctxMenu.massStability'),
          icon: <GaugeIcon size={16} weight="regular" color="#f0a040" />,
          submenu: [
            {
              label: t('ctxMenu.massStable'),
              checked: massStatus === 'stable' || massStatus === 'moreThan50',
              action: () => updateConnection(eid, { massStatus: 'stable' }),
            },
            {
              label: t('ctxMenu.massDestab'),
              checked: massStatus === 'destabilized',
              action: () => updateConnection(eid, { massStatus: 'destabilized' }),
            },
            {
              label: t('ctxMenu.massCrit'),
              checked: massStatus === 'critical',
              action: () => updateConnection(eid, { massStatus: 'critical' }),
            },
          ],
        },
        ]),
      ];
    }

    if (contextMenu.nodeId) {
      const sys = systems.find((s) => s.id === contextMenu.nodeId);
      const selectedNodeIds = contextMenu.selectedNodeIds ?? [contextMenu.nodeId];
      const selectedNodes   = nodes.filter((n) => selectedNodeIds.includes(n.id));
      const multiSelected   = selectedNodes.length > 1;

      // Copy the system name. On the node rather than only in the panel because
      // the map is where you are when someone asks "what's it called?", and a
      // visible button on every node would clutter the canvas for a rare action.
      // Copies the REAL name, never the alias — it is for pasting into the game.
      const copyNameItem = !multiSelected && sys ? [{
        label: t('ctxMenu.copyName'),
        icon: <CopyIcon size={16} weight="regular" color="#9aa7bd" />,
        action: () => {
          navigator.clipboard.writeText(sys.name)
            .then(() => toast.success(t('systemPanel.nameCopied', { name: sys.name })))
            .catch(() => toast.error(t('systemPanel.copyFailed')));
        },
      }] : [];

      const waypointItems = !multiSelected && sys?.eveSystemId ? [
        {
          label: t('waypoint.setDestination'),
          icon: <MapPinSimpleIcon size={16} weight="regular" color="#3ddc84" />,
          action: () => { setDestination(sys.eveSystemId!, sys.name).catch(() => {}); },
        },
        {
          label: t('waypoint.addWaypoint'),
          icon: <PathIcon size={16} weight="regular" color="#5a9af8" />,
          action: () => { addWaypoint(sys.eveSystemId!, sys.name).catch(() => {}); },
        },
      ] : [];
      // Fleet transit check, to this system (FleetTransitModal).
      const fleetItems = !multiSelected && sys ? [{
        label: t('fleetTransit.ctx'),
        icon: <UsersThreeIcon size={16} weight="regular" color="#5ac8a8" />,
        action: () => useMapStore.getState().openFleetTransit(sys.id),
      }] : [];
      const jumpRangeItems = !multiSelected && sys?.eveSystemId ? [
        {
          label: t('ctxMenu.jumpRangeFrom'),
          icon: <MapPinSimpleIcon size={16} weight="regular" color="#b57bff" />,
          action: () => useJumpRangeStore.getState().setStaging(sys.eveSystemId!, sys.name),
        },
        ...(useJumpRangeStore.getState().stagingId != null ? [{
          label: t('ctxMenu.jumpRangeClear'),
          icon: <XIcon size={16} weight="regular" color="#b57bff" />,
          action: () => useJumpRangeStore.getState().setStaging(null),
        }] : []),
      ] : [];

      const multiItems = multiSelected ? [
        {
          label: t("ctxMenu.lockSelected", { count: selectedNodes.length }),
          icon: <LockIcon size={16} weight="regular" color="#f5c518" />,
          action: () => selectedNodes.forEach((n) => updateSystem(n.id, { locked: true })),
        },
        {
          label: t("ctxMenu.unlockSelected", { count: selectedNodes.length }),
          icon: <LockOpenIcon size={16} weight="regular" color="#f5c518" />,
          action: () => selectedNodes.forEach((n) => updateSystem(n.id, { locked: false })),
        },
        {
          label: t("ctxMenu.markCleared", { count: selectedNodes.length }),
          icon: <CheckIcon size={16} weight="regular" />,
          action: () => selectedNodes.forEach((n) => updateSystem(n.id, { status: 'cleared' })),
        },
        {
          // Tidy layout for just these: their real New Eden shape, where they
          // are now; everything else stays put.
          label: t("ctxMenu.tidySelected", { count: selectedNodes.length }),
          icon: <MapTrifoldIcon size={16} weight="regular" color="#5a9af8" />,
          action: () => {
            const mapId = useMapStore.getState().activeMapId;
            if (!mapId) return;
            api<{ repositioned: number }>(`/api/maps/${mapId}/geographic-layout`, {
              method: 'POST', body: JSON.stringify({ systemIds: selectedNodes.map((n) => n.id) }),
            })
              .then((r) => toast.success(t('mapSidebar.tidyLayoutDone', { n: r.repositioned })))
              .catch((err) => toast.error(err instanceof ApiError && err.code === 'layout_busy'
                ? t('mapSidebar.layoutBusy') : t('mapSidebar.tidyLayoutFailed')));
          },
        },
      ] : [];

      // Draw a connection by picking two systems instead of dragging between
      // handles: this stages the source, and the next node clicked becomes the
      // target. Single selection only — the target is what the next click
      // means, so a multi-select source has no sensible reading.
      const connectItem = !multiSelected ? [
        {
          label: t('ctxMenu.connectTo'),
          icon: <LinkSimpleIcon size={16} weight="regular" color="#5a9af8" />,
          action: () => {
            setConnectSource(contextMenu.nodeId!);
            toast.info(t('ctxMenu.connectToHint', { system: sys?.alias || sys?.name || '' }));
          },
        },
      ] : [];

      // "Set as home" / "Unset home" — single selection only; isHome is a
      // mutually-exclusive flag, so setting one clears whichever was home before.
      const homeItem = !multiSelected ? [
        sys?.isHome
          ? {
              label: t('ctxMenu.unsetHome'),
              icon:  <HouseIcon size={16} weight="regular" color="#f0a040" />,
              action: () => updateSystem(contextMenu.nodeId!, { isHome: false }),
            }
          : {
              label: t('ctxMenu.setHome'),
              icon:  <HouseIcon size={16} weight="regular" color="#f0a040" />,
              action: () => {
                // Clear any previously-set home so only one exists at a time.
                const oldHome = systems.find((s) => s.isHome);
                if (oldHome && oldHome.id !== contextMenu.nodeId)
                  updateSystem(oldHome.id, { isHome: false });
                updateSystem(contextMenu.nodeId!, { isHome: true });
              },
            },
      ] : [];

      // "Route from here": route panes (Closest Systems, A0, scout exits...)
      // count jumps from this system rather than from a character, e.g. an
      // exit nobody is sitting in. Until cleared; single selection only.
      const routeFromItem = !multiSelected && sys?.eveSystemId != null ? [
        routeFromSystem?.eveSystemId === sys.eveSystemId
          ? {
              label: t('ctxMenu.stopRouteFromHere'),
              icon:  <NavigationArrowIcon size={16} weight="regular" color="#5a9af8" />,
              action: () => setRouteFromSystem(null),
            }
          : {
              label: t('ctxMenu.routeFromHere'),
              icon:  <NavigationArrowIcon size={16} weight="regular" color="#5a9af8" />,
              action: () => {
                setRouteFromSystem({ eveSystemId: sys.eveSystemId!, systemName: sys.name, systemClass: sys.systemClass });
                routeTo({ id: sys.eveSystemId!, name: sys.name, end: 'from' });
              },
            },
        // The other end: this system into the Route Planner's To field.
        {
          label:  t('ctxMenu.routeToHere'),
          icon:   <NavigationArrowIcon size={16} weight="regular" color="#3ddc84" style={{ transform: 'scaleX(-1)' }} />,
          action: () => routeTo({ id: sys.eveSystemId!, name: sys.name, end: 'to' }),
        },
      ] : [];

      // Display-only alias — rename the node on this map. Toggles to "Clear alias"
      // (restoring the real name) once one is set. The real name is untouched.
      // Chain number by hand: to fix one, or number a system reached before
      // numbering was on. Home has none.
      const chainItem = !multiSelected && chainNumbering && sys && !sys.isHome ? [{
        label: t('chainNumber.set'),
        icon:  <HashIcon size={16} weight="regular" />,
        action: () => setChainDialogFor(contextMenu.nodeId!),
      }] : [];

      // Clear the chain numbers of the clicked system or the selection, kept
      // so the Bookmarks section can put them back (utils/chainClear.ts).
      const numberedIds = selectedNodes.filter((n) => systems.find((x) => x.id === n.id)?.chainLabel).map((n) => n.id);
      const clearChainItem = canEdit && numberedIds.length ? [{
        label: t('chainNumber.clearSelected', { count: numberedIds.length }),
        icon:  <HashIcon size={16} weight="regular" />,
        action: () => setChainClearIds(numberedIds),
      }] : [];

      const aliasItem = !multiSelected ? [
        sys?.alias
          ? {
              label: t('ctxMenu.clearAlias'),
              icon:  <TextAaIcon size={16} weight="regular" />,
              action: () => updateSystem(contextMenu.nodeId!, { alias: null }),
            }
          : {
              label: t('ctxMenu.setAlias'),
              icon:  <TextAaIcon size={16} weight="regular" />,
              action: () => setAliasDialogFor(contextMenu.nodeId!),
            },
      ] : [];

      // Manual intel tag. Built-in options + the user's custom intels, each
      // rendered with a colored swatch via an inline span. Submenu shows a
      // check mark next to the currently-applied tag so the user can
      // recognise their choice at a glance.
      const BUILTIN_INTEL: Array<{ value: SystemIntel; label: string }> = [
        { value: 'friendly', label: t('ctxMenu.intelFriendly') },
        { value: 'hostile',  label: t('ctxMenu.intelHostile') },
        { value: 'occupied', label: t('ctxMenu.intelOccupied') },
        { value: 'empty',    label: t('ctxMenu.intelEmpty') },
      ];
      const intelSwatch = (value: SystemIntel) => {
        const c = resolveIntelColor(value, customIntel);
        if (!c) return undefined;
        return <span className="intel-swatch" style={{ background: c }} aria-hidden="true" />;
      };
      const customEntries = customIntel.map((ci) => ({ value: ci.id, label: ci.label || t('ctxMenu.intelUnnamed') }));
      const intelItem = !multiSelected ? [
        {
          label: t('ctxMenu.setIntel'),
          icon:  <EyeIcon size={16} weight="regular" color="#6ea0ff" />,
          submenu: [
            ...BUILTIN_INTEL.map((o) => ({
              label:   o.label,
              icon:    intelSwatch(o.value),
              checked: sys?.intel === o.value,
              action:  () => updateSystem(contextMenu.nodeId!, { intel: o.value }),
            })),
            ...(customEntries.length > 0 ? [{ separator: true as const }] : []),
            ...customEntries.map((o) => ({
              label:   o.label,
              icon:    intelSwatch(o.value),
              checked: sys?.intel === o.value,
              action:  () => updateSystem(contextMenu.nodeId!, { intel: o.value }),
            })),
            { separator: true as const },
            {
              label:   t('ctxMenu.clearIntel'),
              checked: !sys?.intel,
              action:  () => updateSystem(contextMenu.nodeId!, { intel: null }),
            },
          ],
        },
      ] : [
        {
          label: t("ctxMenu.setIntelFor", { count: selectedNodes.length }),
          icon:  <EyeIcon size={16} weight="regular" color="#6ea0ff" />,
          submenu: [
            ...BUILTIN_INTEL.map((o) => ({
              label:  o.label,
              icon:   intelSwatch(o.value),
              action: () => selectedNodes.forEach((n) => updateSystem(n.id, { intel: o.value })),
            })),
            ...(customEntries.length > 0 ? [{ separator: true as const }] : []),
            ...customEntries.map((o) => ({
              label:  o.label,
              icon:   intelSwatch(o.value),
              action: () => selectedNodes.forEach((n) => updateSystem(n.id, { intel: o.value })),
            })),
            { separator: true as const },
            {
              label:  t('ctxMenu.clearIntel'),
              action: () => selectedNodes.forEach((n) => updateSystem(n.id, { intel: null })),
            },
          ],
        },
      ];

      // Watchlist: put the system (or the selection) in a group of the pilot's
      // own watchlist, or take it off. One already there moves.
      const watchNames = [...new Set((multiSelected ? selectedNodes.map((n) => n.id) : [contextMenu.nodeId!])
        .map((id) => systems.find((s) => s.id === id))
        .filter((s) => s?.eveSystemId != null)
        .map((s) => s!.name))];
      const watched = watchNames.map((n) => watchEntryFor(watchEntries, n));
      const inGroup = (g: string | undefined) => watched.every((e) => !!e && e.group === g);
      const watchItem = watchNames.length > 0 ? [{
        label: t('watchlist.add'),
        icon:  <BinocularsIcon size={16} weight="regular" color="#f5a623" />,
        submenu: [
          { label: t('watchlist.noGroup'), checked: inGroup(undefined), action: () => addToWatchlist(watchNames, undefined) },
          ...watchGroups(watchEntries).map((g) => ({
            label: g, checked: inGroup(g), action: () => addToWatchlist(watchNames, g),
          })),
          { label: `${t('watchlist.newGroup')}…`, checked: false, action: () => setNewWatchGroupFor(watchNames) },
          ...(watched.some(Boolean) ? [
            { separator: true as const },
            { label: t('watchlist.remove'), checked: false, action: () => setWatchEntries(unwatchSystems(watchEntries, watchNames)) },
          ] : []),
        ],
      }] : [];

      // Useful Systems folders: the pilot's own lists of systems, each with a
      // label. Picking one asks for the label (one system) before adding.
      const folderSystems = [...new Map((multiSelected ? selectedNodes.map((n) => n.id) : [contextMenu.nodeId!])
        .map((id) => systems.find((s) => s.id === id))
        .filter((s) => s?.eveSystemId != null)
        .map((s) => [s!.eveSystemId as number, { id: s!.eveSystemId as number, name: s!.name }])).values()];
      const folderItem = folderSystems.length > 0 ? [{
        label: t('useful.addToFolder'),
        icon:  <FolderSimpleIcon size={16} weight="regular" color="#f5a623" />,
        submenu: [
          ...usefulFolders.map((f) => ({
            label: f.name,
            checked: folderSystems.every((x) => f.systems.some((s) => s.id === x.id)),
            action: () => setFolderAdd({ systems: folderSystems, folderId: f.id }),
          })),
          { label: `${t('useful.newFolder')}…`, checked: false, action: () => setFolderAdd({ systems: folderSystems, folderId: null }) },
        ],
      }] : [];

      // Tag: a single A-Z / 0-9 badge before the system name. The flyout is a
      // grid of characters plus a clear cell; picking one persists through the
      // same updateSystem path and closes the menu. Single-select only.
      const tagItem = !multiSelected ? [{
        label: t('ctxMenu.tag'),
        icon:  <HashIcon size={16} weight="regular" color="#f5a623" />,
        flyout: (close: () => void) => (
          <div className="tag-picker">
            {TAG_CHARS.map((c) => (
              <button
                key={c}
                className={`tag-picker__cell${sys?.tag === c ? ' tag-picker__cell--active' : ''}`}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  // Toggle: re-picking the current tag clears it.
                  updateSystem(contextMenu.nodeId!, { tag: sys?.tag === c ? null : c });
                  close();
                }}
              >
                {c}
              </button>
            ))}
            <button
              className="tag-picker__cell tag-picker__cell--clear"
              disabled={!sys?.tag}
              aria-label={t('ctxMenu.clearTag')}
              data-tooltip={t('ctxMenu.clearTag')}
              onMouseDown={(e) => {
                e.stopPropagation();
                updateSystem(contextMenu.nodeId!, { tag: null });
                close();
              }}
            >
              <ProhibitIcon size={15} weight="regular" />
            </button>
          </div>
        ),
      }] : [];

      // Labels: toggle predefined coloured pills (A/B/C/1/2/3), open the custom
      // dialog, or clear all. Single-select only — each toggle persists via the
      // same updateSystem path intel uses. Closes the menu on click (reopen to
      // toggle more), matching the rest of the menu.
      const labelItem = !multiSelected ? [{
        label: t('ctxMenu.labels'),
        icon:  <BookmarkSimpleIcon size={16} weight="regular" color="#cbd5e1" />,
        submenu: [
          {
            label:  t('ctxMenu.customLabel'),
            icon:   <TextAaIcon size={15} weight="regular" />,
            action: () => setLabelDialogFor(contextMenu.nodeId!),
          },
          {
            label:  t('ctxMenu.clearLabels'),
            icon:   <TrashIcon size={15} weight="regular" />,
            disabled: !(sys?.labels?.length || sys?.customLabels?.length),
            action: () => updateSystem(contextMenu.nodeId!, { labels: [], customLabels: [] }),
          },
          { separator: true as const },
          ...PREDEFINED_LABELS.map((l) => ({
            label:   t('ctxMenu.labelNamed', { name: l.char }),
            icon:    <span className="label-swatch" style={{ background: l.color }}>{l.char}</span>,
            checked: (sys?.labels ?? []).includes(l.id),
            action:  () => {
              const cur  = sys?.labels ?? [];
              const next = cur.includes(l.id) ? cur.filter((x) => x !== l.id) : [...cur, l.id];
              updateSystem(contextMenu.nodeId!, { labels: next });
            },
          })),
        ],
      }] : [];

      // "Add adjacent" — k-space only. Lists the source system's gate neighbours
      // (map_stargates); ones already on the map show checked + disabled. Picking
      // a missing one drops it in beside the source with a stargate connection.
      const isKspace = !multiSelected && !!sys?.eveSystemId && KSPACE_CLASSES.has(sys.systemClass);
      const addAdjacent = (adj: AdjacentSystem) => {
        const src = systems.find((s) => s.id === contextMenu.nodeId);
        if (!src) return;
        // Reuse the exact placement live tracking uses: the next free slot around
        // the source, starting in the user's preferred direction and rotating
        // clockwise, collision-checked against every node. Reading the current
        // `systems` each call means successive adds don't overlap each other.
        const cell = getPlacementCell();
        const direction = normalizePlacement(readUserSetting<string>('nexum.map.placement', 'east'));
        // On the side of the source it lies on the star map, so a run of
        // gates comes out in its real shape.
        const pos = findFreePosition(src.position, systems, cell.w || 220, cell.h || 120, PLACEMENT_GAP, direction, snapToGrid, readPlacementPattern(), readPlaceByStars() ? adj.bearing ?? null : null);
        const newId = addSystem(adj.name, adj.systemClass as SystemClass, pos, {
          eveSystemId: adj.eveSystemId,
          regionName:  adj.regionName,
        });
        const { sourceHandle, targetHandle } = pickHandles(src.position, pos);
        const connId = addConnection(contextMenu.nodeId!, newId, sourceHandle, targetHandle);
        updateConnection(connId, { connectionType: 'gate' });
      };
      const adjacentSubmenu = (): ContextMenuItem[] => {
        const state = sys?.eveSystemId != null ? adjacent[sys.eveSystemId] : undefined;
        if (state === undefined || state === 'loading') return [{ label: t('ctxMenu.addAdjacentLoading'), disabled: true }];
        if (state === 'error') return [{ label: t('ctxMenu.addAdjacentError'), disabled: true }];
        if (state.length === 0) return [{ label: t('ctxMenu.addAdjacentNone'), disabled: true }];
        const present = new Set(systems.map((s) => s.eveSystemId).filter((x): x is number => x != null));
        return state.map((adj) => {
          const already = present.has(adj.eveSystemId);
          return {
            label:   adj.name,
            icon:    <span className="intel-swatch" style={{ background: truesecColor(adj.security ?? 0) }} aria-hidden="true" />,
            checked: already,
            disabled: already,
            action:  already ? undefined : () => addAdjacent(adj),
          };
        });
      };
      const addConnectedItem: ContextMenuItem[] = !multiSelected ? [{
        label: t('ctxMenu.addConnected'),
        icon:  <PlusIcon size={16} weight="regular" color="#4dd9ac" />,
        action: () => {
          const src = systems.find((s) => s.id === contextMenu.nodeId);
          if (!src) return;
          // Same placement rule as "Add adjacent" and live tracking: the next
          // free slot around the source in the user's preferred direction.
          const cell = getPlacementCell();
          const direction = normalizePlacement(readUserSetting<string>('nexum.map.placement', 'east'));
          const pos = findFreePosition(src.position, systems, cell.w || 220, cell.h || 120, PLACEMENT_GAP, direction, snapToGrid, readPlacementPattern());
          setConnectAdd({ nodeId: contextMenu.nodeId!, position: pos });
        },
      }] : [];

      const adjacentItem: ContextMenuItem[] = isKspace ? [{
        label: t('ctxMenu.addAdjacent'),
        icon:  <PlusIcon size={16} weight="regular" color="#5a9af8" />,
        submenu: adjacentSubmenu(),
      }] : [];

      const lockItem: ContextMenuItem = {
        label: sys?.locked ? t('ctxMenu.unlockSystem') : t('ctxMenu.lockSystem'),
        icon:  sys?.locked
          ? <LockOpenIcon size={16} weight="regular" color="#f5c518" />
          : <LockIcon     size={16} weight="regular" color="#f5c518" />,
        action: () => lockSystem(contextMenu.nodeId!),
      };
      const keepItem: ContextMenuItem = {
        label: sys?.keep ? t('ctxMenu.unkeepSystem') : t('ctxMenu.keepSystem'),
        icon:  <PushPinIcon size={16} weight={sys?.keep ? 'fill' : 'regular'} color="#5a9af8" />,
        action: () => { if (sys) updateSystem(sys.id, { keep: !sys.keep }); },
      };
      const removeItem: ContextMenuItem[] = !sys?.locked ? [{
        label: multiSelected ? t('ctxMenu.removeSystems', { count: selectedNodes.filter((n) => !systems.find((s) => s.id === n.id)?.locked).length }) : t('ctxMenu.removeSystem'),
        icon: <XIcon size={16} weight="regular" color="#e25a5a" />,
        action: () => {
          if (multiSelected) {
            removeSystems(selectedNodes
              .filter((n) => !systems.find((s) => s.id === n.id)?.locked)
              .map((n) => n.id));
          } else {
            removeSystem(contextMenu.nodeId!);
          }
        },
      }] : [];

      // Grouped so the menu stays short (#ctx menu redesign): one-click
      // toggles as an icon strip on top, the most used rows (destination,
      // waypoint) next, then submenus by intent. The menu has a search box,
      // so anything in a submenu is also a few letters away.
      const btn = (i: ContextMenuItem, more: Partial<ContextMenuStripButton> = {}): ContextMenuStripButton[] =>
        'label' in i && i.action ? [{ label: i.label, icon: i.icon, action: i.action, ...more }] : [];
      const stripItem: ContextMenuItem[] = !multiSelected && sys ? [{ strip: [
        ...homeItem.flatMap((i) => btn(i, { active: !!sys.isHome })),
        ...btn(lockItem, { active: !!sys.locked }),
        ...btn(keepItem, { active: !!sys.keep }),
        ...copyNameItem.flatMap((i) => btn(i)),
        ...removeItem.flatMap((i) => btn(i, { danger: true })),
      ] }] : [];
      const sub = (label: string, icon: ReactNode, items: ContextMenuItem[]): ContextMenuItem[] =>
        items.length ? [{ label, icon, submenu: items }] : [];
      const connectMenu = sub(t('ctxMenu.connectMenu'), <LinkSimpleIcon size={16} weight="regular" color="#5a9af8" />,
        [...connectItem, ...addConnectedItem, ...adjacentItem]);
      // Kill intel sits with the intel marks: both are what's going on there.
      const killIntel = !multiSelected && sys?.eveSystemId ? systemIntelItem(sys.eveSystemId, sys.name) : [];
      const intelMenu: ContextMenuItem[] = intelItem.map((i) => ('submenu' in i && i.submenu && killIntel.length
        ? { ...i, submenu: [...killIntel, { separator: true as const }, ...i.submenu] }
        : i));
      const saveToMenu = sub(t('ctxMenu.saveTo'), <FolderPlusIcon size={16} weight="regular" color="#f5a623" />,
        [...watchItem, ...folderItem]);
      const travelMenu = sub(t('ctxMenu.routeRange'), <NavigationArrowIcon size={16} weight="regular" color="#5a9af8" />,
        [...routeFromItem, ...jumpRangeItems, ...fleetItems]);
      const sendTo = !multiSelected && sys?.eveSystemId ? sendToItem(sys.eveSystemId, sys.name) : [];
      const copyMenu = sub(t('ctxMenu.copyExport'), <CopyIcon size={16} weight="regular" />, copySystemsItem);

      // In groups, a divider between each; a group with nothing to offer
      // (multi-select, w-space, no eve id...) is left out with its divider.
      const groups: ContextMenuItem[][] = [
        stripItem,
        // Most used: where your ship goes next
        waypointItems,
        // The selection as a whole
        multiItems,
        // Linking it to others
        connectMenu,
        // Naming and marking it
        [...aliasItem, ...chainItem, ...clearChainItem, ...tagItem, ...intelMenu, ...labelItem, ...saveToMenu],
        // Travel and taking it elsewhere
        [...travelMenu, ...sendTo, ...copyMenu],
        // Removing a selection (one system's remove is on the strip)
        multiSelected ? removeItem : [],
      ];
      return groups
        .filter((g) => g.length > 0)
        .flatMap((g, i) => (i === 0 ? g : [{ separator: true as const }, ...g]));
    }

    // Systems a pilot is in: you, anyone else viewing this map, your alts and
    // your fleet. Both sweeps skip them. A hole whose only link expired is
    // still where you're sitting, and deleting it under you loses its sigs.
    // An alt that's logged off counts only in a wormhole, where it's parked and
    // the system's sigs matter. Its last k-space system kept stale highsec
    // stops (Autama) on the map that neither sweep would offer to remove.
    const kspace = (s: typeof systems[number]) => KSPACE_CLASSES.has(s.systemClass);
    const occupied = (s: typeof systems[number]) =>
      s.id === currentSystemId ||
      (s.eveSystemId != null && (
        !!presenceBySystem.get(s.eveSystemId)?.length ||
        !!accountLocations.bySystem.get(s.eveSystemId)?.some((c) => c.online || !kspace(s)) ||
        !!heatFleet.bySystem.get(s.eveSystemId)?.length
      ));

    const homeSystem = systems.find((s) => s.isHome) ?? null;

    // Systems reachable from home, over live links only or over every link.
    const reachFromHome = (includeBroken: boolean): Set<string> => {
      const reached = new Set<string>();
      if (!homeSystem) return reached;
      const adj = new Map<string, string[]>();
      const link = (a: string, b: string) => {
        const list = adj.get(a);
        if (list) list.push(b); else adj.set(a, [b]);
      };
      for (const c of connections) {
        if (c.broken && !includeBroken) continue;
        link(c.sourceId, c.targetId); link(c.targetId, c.sourceId);
      }
      reached.add(homeSystem.id);
      const queue = [homeSystem.id];
      for (let i = 0; i < queue.length; i++) {
        for (const next of adj.get(queue[i]) ?? []) {
          if (reached.has(next)) continue;
          reached.add(next);
          queue.push(next);
        }
      }
      return reached;
    };
    const reachedLive = reachFromHome(false);
    const reachedAny  = reachFromHome(true);

    // Orphans: systems with no *valid* connection — none at all, or only
    // broken (scissored) ones — and systems behind a scissor: home reaches
    // them only through a broken link. Paste over home's sigs and the chain
    // past the severed hole goes too, though its own links are still live
    // because nobody has scanned out there. Home, locked and occupied systems
    // are protected.
    // Kept, locked or named on your own watchlist: left alone. Only entries
    // naming a system count; a rule like "every C5" would protect half the map.
    const protectedSys = (s: MapSystem) => s.locked || !!s.keep || watchedNames.has(s.name.trim().toUpperCase());
    const orphanIds = systems
      .filter((s) =>
        !s.isHome && !protectedSys(s) && !occupied(s) && (
          !connections.some((c) => !c.broken && (c.sourceId === s.id || c.targetId === s.id)) ||
          (reachedAny.has(s.id) && !reachedLive.has(s.id))
        ),
      )
      .map((s) => s.id);

    // Systems with no route back to home at all, not even through a scissored
    // link — a branch left behind once a collapsed chain's links were cleaned
    // up. Locked and occupied systems are protected, same as the orphan sweep —
    // locking one is how you say "leave this alone".
    const strandedIds = homeSystem
      ? systems.filter((sys) => !reachedAny.has(sys.id) && !sys.isHome && !protectedSys(sys) && !occupied(sys)).map((sys) => sys.id)
      : [];

    return [
      {
        label: t('ctxMenu.selectAll'),
        icon: <SelectionAllIcon size={14} weight="regular" />,
        action: () => setNodes((ns) => ns.map((n) => ({ ...n, selected: true }))),
        disabled: nodes.length === 0,
      },
      { separator: true as const },
      {
        label: t('ctxMenu.addSystem'),
        icon: <PlusIcon size={16} weight="regular" />,
        action: () => setPendingPosition({ x: contextMenu.flowX - 75, y: contextMenu.flowY - 40 }),
      },
      {
        label: t('ctxMenu.importSystems'),
        icon: <UploadSimpleIcon size={16} weight="regular" />,
        action: () => setImportAt({ x: contextMenu.flowX, y: contextMenu.flowY }),
      },
      {
        label: t('ctxMenu.pasteSystems'),
        icon: <ClipboardTextIcon size={16} weight="regular" />,
        action: () => pasteFromMenu({ x: contextMenu.flowX, y: contextMenu.flowY }),
      },
      { separator: true as const },
      ...notesItems(contextMenu.flowX, contextMenu.flowY),
      { separator: true as const },
      {
        // Named as the map sidebar's section; the rest of it is there.
        label: t('settingsUi.tidy'),
        icon: <SparkleIcon size={15} weight="regular" />,
        disabled: nodes.length === 0,
        submenu: [
          {
            label: t('ctxMenu.optimizeConnections'),
            icon: <LinkSimpleIcon size={15} weight="regular" />,
            action: () => optimizeConnections(),
            disabled: connections.length === 0,
          },
          {
            label: t('ctxMenu.spreadNodes'),
            icon: <ArrowsOutIcon size={15} weight="regular" />,
            action: () => requestAutoLayout(),
            disabled: nodes.length === 0,
          },
        ],
      },
      { separator: true as const },
      {
        label: t('ctxMenu.removeOrphans', { count: orphanIds.length }),
        icon: <LinkBreakIcon size={15} weight="regular" color="#e25a5a" />,
        action: () => {
          if (orphanIds.length === 0) return;
          if (shouldSkipConfirm()) removeSystems(orphanIds, 'delete');
          else setOrphanConfirm({ ids: orphanIds });
        },
        disabled: orphanIds.length === 0,
      },
      {
        // Without a home there's nothing to be cut off from; say so rather
        // than a bare 0 that reads as "nothing to clean up".
        label: homeSystem
          ? t('ctxMenu.removeStranded', { count: strandedIds.length })
          : t('ctxMenu.removeStrandedNoHome'),
        icon: <BroomIcon size={15} weight="regular" color="#e25a5a" />,
        action: () => {
          if (strandedIds.length === 0 || !homeSystem) return;
          // Honours the same "don't ask again" preference as the orphan sweep —
          // the shared confirm offers that checkbox, so ignoring it here would
          // be a promise the dialog doesn't keep.
          if (shouldSkipConfirm()) removeSystems(strandedIds, 'delete');
          else setStrandedConfirm({ ids: strandedIds, home: systemDisplayName(homeSystem) });
        },
        disabled: strandedIds.length === 0,
      },
    ];
  })();

  return (
    <HeatmapContext.Provider value={heatmapState}>
    <PilotSightContext.Provider value={pilotSights}>
    <div className="map-canvas" data-tour="map" ref={wrapperRef} style={{ background: bgColor }}>
      {linkEndDrag && (
        <svg className="link-end-drag" aria-hidden="true">
          <line x1={linkEndDrag.x1} y1={linkEndDrag.y1} x2={linkEndDrag.x2} y2={linkEndDrag.y2} />
        </svg>
      )}
      {bgImageLayer && <div className="map-canvas__image" style={bgImageLayer} aria-hidden="true" />}
      {/* connectOnClick={false}: React Flow joins a source handle to a target
          handle on CLICK by default. Easy Connect lays a full-node source
          handle over every system so you can drag from anywhere on it, which
          also turns "click one system, then click another" into a connection
          -- silently linking two systems somebody was only trying to look at.
          Connections are made by dragging, here and from the context menu's
          "Connect to system", so the click route was only ever a surprise. */}
      <ReactFlow
        className={routeLinksOn ? 'map-flow--routed' : undefined}
        ariaLabelConfig={ariaLabelConfig}
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        connectOnClick={false}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onNodeMouseEnter={onNodeMouseEnter}
        onNodeMouseLeave={onNodeMouseLeave}
        onPaneContextMenu={onPaneContextMenu}
        onNodeContextMenu={onNodeContextMenu}
        onEdgeContextMenu={onEdgeContextMenu}
        onEdgeClick={onEdgeClick}
        proOptions={{ hideAttribution: true }}
        onSelectionContextMenu={onSelectionContextMenu}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        onSelectionChange={onSelectionChange}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        connectionMode={ConnectionMode.Loose}
        nodesConnectable={canEdit}
        nodesDraggable={canEdit}
        // A draggable node's click (which is what selects the system) is
        // swallowed if the pointer moves at all between press and release --
        // React Flow's default allowance is 0px, so a twitch of the mouse or
        // trackpad made clicks randomly do nothing. A few px of slack fixes it.
        nodeClickDistance={NODE_CLICK_DISTANCE}
        // Selection BOX stays shift-only: dragging with Ctrl/Cmd held is a
        // pan or zoom gesture on most setups, so co-opting it would be worse
        // than leaving it. Only click-to-add gains the extra modifier.
        multiSelectionKeyCode={MULTI_SELECT_KEYS}
        selectionKeyCode="Shift"
        snapToGrid={snapToGrid}
        snapGrid={[20, 20]}
        fitView
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        zoomOnScroll={!invertZoom}
        zoomOnPinch={!invertZoom}
        deleteKeyCode={null}
      >
        {/* Snow behind the systems in the Christmas season (utils/seasonal.ts). */}
        {season === 'christmas' && <Snowfall />}
        {season === 'halloween' && <Bats />}
        {showGrid && <Background
          variant={gridLines ? BackgroundVariant.Lines : BackgroundVariant.Dots}
          gap={snapToGrid ? 20 : 24}
          // Snap dots mark the snap points, so they need to read clearly; the
          // plain background dots (snap off) stay faint.
          size={gridDots ? SNAP_DOT_SIZE : 1}
          // The default offset lines the Lines grid up with the snap points but
          // leaves dots half a cell off them. React Flow shifts the pattern by
          // the offset, falling back to half the gap when it's 0, and draws a dot
          // `radius` in from its tile's corner. An offset of the radius puts the
          // dot centres on the snap points.
          offset={gridDots ? SNAP_DOT_SIZE / 2 : undefined}
          color={gridColor}
        />}
        <Controls
          position={controlsPosition}
          style={adLift && controlsPosition === 'bottom-right' ? { marginBottom: 15 + adLift } : undefined}
        >
          <ControlButton
            onClick={centerOnMe}
            disabled={!currentSystemId}
            title={t('mapControls.centerOnMe')}
            aria-label={t('mapControls.centerOnMe')}
          >
            <CrosshairSimpleIcon size={14} weight="bold" />
          </ControlButton>
          <ControlButton
            onClick={() => setKeyOpen((o) => !o)}
            title={t('mapKey.title')}
            aria-label={t('mapKey.title')}
            aria-expanded={keyOpen}
          >
            <QuestionIcon size={14} weight="bold" />
          </ControlButton>
        </Controls>
        <FlowerRedraw
          canEdit={canEdit && !shareView}
          position={showMinimap && minimapPosition === 'top-right' ? 'top-left' : 'top-right'}
        />
        {showMinimap && (
          <MiniMap
            key={colorVision}
            pannable
            zoomable
            position={minimapPosition}
            nodeColor={(n) => minimapColorById.get(n.id) ?? '#333'}
            maskColor="rgba(13,17,23,0.85)"
            onClick={(_e, position) => {
              const zoom = getZoom();
              const rfEl = document.querySelector<HTMLElement>('.react-flow');
              const cW = rfEl?.offsetWidth  ?? window.innerWidth;
              const cH = rfEl?.offsetHeight ?? window.innerHeight;
              setViewport(
                { x: cW / 2 - position.x * zoom, y: cH / 2 - position.y * zoom, zoom },
                { duration: 300 },
              );
            }}
            style={{
              background: 'var(--surface-well)',
              border: '3px solid var(--border)',
              borderRadius: '8px',
              // The sidebar opens from the right and overlaps anything in
              // the right two corners; left-anchored minimaps don't need
              // the dodge.
              ...(minimapDodgesSidebar
                ? { right: mapOptionsOpen ? sidebarDodge : 8, transition: 'right 0.2s ease' }
                : {}),
              ...(adLift && minimapPosition === 'bottom-right' ? { marginBottom: 15 + adLift } : {}),
            }}
          />
        )}
        <MapNotesLayer />
      </ReactFlow>
      <ReplayView />

      {adsInfo && !adsInfo.hidden && <AdBanner info={adsInfo} right={mapOptionsOpen ? sidebarDodge : 8} />}

      {showCanvasHint && <div className="map-canvas__hint">{t('ctxMenu.canvasHint')}</div>}

      {keyOpen && <MapKey onClose={closeKey} side={controlsPosition === 'bottom-right' ? 'right' : 'left'} />}

      {contextMenu && (
        <ContextMenu
          x={contextMenu.screenX}
          y={contextMenu.screenY}
          items={ctxItems}
          onClose={() => setContextMenu(null)}
        />
      )}

      {pendingPosition && (
        <AddSystemModal position={pendingPosition} onClose={() => setPendingPosition(null)} />
      )}
      <SendToCharactersModal />
      <IntelModal />
      {connectAdd && (
        <AddSystemModal
          position={connectAdd.position}
          title={t('ctxMenu.addConnected')}
          onClose={() => setConnectAdd(null)}
          onSubmit={(name, cls, pos, opts) => {
            const src = systems.find((sy) => sy.id === connectAdd.nodeId);
            if (!src) return;
            // Picking something already mapped links to THAT node rather than
            // dropping a duplicate -- which also makes this a one-dialog
            // replacement for "Connect to" + a second click on the canvas.
            const existing = systems.find((sy) =>
              (opts.eveSystemId != null && sy.eveSystemId === opts.eveSystemId)
              || sy.name.toLowerCase() === name.toLowerCase());
            if (existing?.id === connectAdd.nodeId) return;   // itself

            // A K-space system goes on the side it really lies (out of a
            // wormhole: across New Eden; from K-space: from the source on
            // the star map); the slot was picked before the system was known.
            const bearing = placementBearing(src, opts);
            if (!existing && bearing != null) {
              const cell = getPlacementCell();
              const direction = normalizePlacement(readUserSetting<string>('nexum.map.placement', 'east'));
              pos = findFreePosition(src.position, systems, cell.w || 220, cell.h || 120, PLACEMENT_GAP, direction, snapToGrid, readPlacementPattern(), bearing);
            }

            const targetId  = existing ? existing.id : addSystem(name, cls, pos, opts);
            const targetPos = existing ? existing.position : pos;

            // Never a second edge between the same pair: the chain reads as one
            // hole per link, and a duplicate would show as two.
            const linked = connections.some((c) =>
              (c.sourceId === connectAdd.nodeId && c.targetId === targetId)
              || (c.targetId === connectAdd.nodeId && c.sourceId === targetId));
            if (!linked) {
              const { sourceHandle, targetHandle } = pickHandles(src.position, targetPos);
              addConnection(connectAdd.nodeId, targetId, sourceHandle, targetHandle);
            }
          }}
        />
      )}

      {labelDialogFor && (() => {
        const sys = systems.find((s) => s.id === labelDialogFor);
        if (!sys) return null;
        return (
          <CustomLabelDialog
            customLabels={sys.customLabels ?? []}
            onChange={(next) => updateSystem(labelDialogFor, { customLabels: next })}
            onClose={() => setLabelDialogFor(null)}
          />
        );
      })()}

      {chainDialogFor && (() => {
        const sys = systems.find((s) => s.id === chainDialogFor);
        if (!sys) return null;
        return (
          <PromptModal
            title={t('chainNumber.setTitle')}
            message={t('chainNumber.setMessage', { name: systemDisplayName(sys) })}
            defaultValue={sys.chainLabel ?? ''}
            placeholder="51"
            confirmLabel={t('actions.save')}
            onConfirm={(value) => {
              const v = value.trim();
              if (v && !CHAIN_LABEL_RE.test(v)) { toast.error(t('chainNumber.invalid')); return; }
              const id = chainDialogFor;
              setChainDialogFor(null);
              if ((v || null) === (sys.chainLabel ?? null)) return;
              // Straight to the server, not the offline queue: a number in use
              // is refused and mustn't be retried. The chain beneath it moves
              // (or goes) on the server and arrives as live updates.
              api(`/api/maps/${activeMapId}/systems/${id}`, {
                method: 'PATCH', body: JSON.stringify({ chainLabel: v || null }),
              }).then(() => {
                useMapStore.getState().applyRemote({ type: 'system.update', id, updates: { chainLabel: v || null } });
              }).catch((err: unknown) => {
                const key = !(err instanceof ApiError) || err.status !== 409 ? 'chainNumber.saveFailed'
                  : err.code === 'chain_label_beneath_own' ? 'chainNumber.beneathOwn' : 'chainNumber.inUse';
                toast.error(t(key, { label: v, from: sys.chainLabel ?? '' }));
              });
            }}
            onCancel={() => setChainDialogFor(null)}
          />
        );
      })()}

      {folderAdd && (
        <FolderAddModal
          systems={folderAdd.systems}
          folderId={folderAdd.folderId}
          onClose={() => setFolderAdd(null)}
        />
      )}

      {newWatchGroupFor && (
        <PromptModal
          title={t('watchlist.newGroup')}
          placeholder={t('watchlist.groupNamePlaceholder')}
          confirmLabel={t('watchlist.add')}
          onConfirm={(name) => { addToWatchlist(newWatchGroupFor, name); setNewWatchGroupFor(null); }}
          onCancel={() => setNewWatchGroupFor(null)}
        />
      )}

      {aliasDialogFor && (() => {
        const sys = systems.find((s) => s.id === aliasDialogFor);
        if (!sys) return null;
        return (
          <PromptModal
            title={t('ctxMenu.aliasTitle')}
            message={t('ctxMenu.aliasMessage', { name: sys.name })}
            defaultValue={sys.alias ?? ''}
            placeholder={sys.name}
            confirmLabel={t('ctxMenu.aliasConfirm')}
            onConfirm={(value) => { updateSystem(aliasDialogFor, { alias: value }); setAliasDialogFor(null); }}
            onCancel={() => setAliasDialogFor(null)}
          />
        );
      })()}

      {strandedConfirm && (
        <ConfirmModal
          message={t('ctxMenu.removeStrandedConfirm', {
            count: strandedConfirm.ids.length,
            home:  strandedConfirm.home,
          })}
          items={namesOf(strandedConfirm.ids)}
          onConfirm={() => {
            removeSystems(strandedConfirm.ids, 'delete');
            setStrandedConfirm(null);
          }}
          onCancel={() => setStrandedConfirm(null)}
        />
      )}

      {importAt && activeMapId && (
        <ImportSystemsModal mapId={activeMapId} anchor={importAt} onClose={() => setImportAt(null)} />
      )}
      {exportIds && activeMapId && (
        <ExportSystemsModal mapId={activeMapId} systemIds={exportIds} onClose={() => setExportIds(null)} />
      )}
      {keyDeleteConfirm && (
        <ConfirmModal
          message={keyDeleteConfirm.name
            ? t('ctxMenu.keyDeleteConfirmOne', { name: keyDeleteConfirm.name })
            : t('ctxMenu.keyDeleteConfirmMany', { count: keyDeleteConfirm.ids.length })}
          onConfirm={() => {
            removeSystems(keyDeleteConfirm.ids);
            setKeyDeleteConfirm(null);
          }}
          onCancel={() => setKeyDeleteConfirm(null)}
          onDontAskAgain={() => setConfirmKeyDelete(false)}
        />
      )}
      {chainClearIds && activeMapId && (
        <ConfirmModal
          message={t(uiLayout === 'new' ? 'chainNumber.clearSelectedConfirmClean' : 'chainNumber.clearSelectedConfirm', { count: chainClearIds.length })}
          items={namesOf(chainClearIds)}
          confirmLabel={t('chainNumber.clearSelected', { count: chainClearIds.length })}
          danger
          showDontAskAgain={false}
          onCancel={() => setChainClearIds(null)}
          onConfirm={() => {
            const ids = chainClearIds;
            setChainClearIds(null);
            clearChainNumbers(activeMapId, ids)
              .then((n) => toast.success(t('chainNumber.cleared', { count: n })))
              .catch((e: unknown) => toast.error(e instanceof Error ? e.message : t('chainNumber.saveFailed')));
          }}
        />
      )}
      {orphanConfirm && (
        <ConfirmModal
          message={t('ctxMenu.removeOrphansConfirm', { count: orphanConfirm.ids.length })}
          items={namesOf(orphanConfirm.ids)}
          onConfirm={() => {
            removeSystems(orphanConfirm.ids, 'delete');
            setOrphanConfirm(null);
          }}
          onCancel={() => setOrphanConfirm(null)}
        />
      )}
    </div>
    </PilotSightContext.Provider>
    </HeatmapContext.Provider>
  );
}
