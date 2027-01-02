import { useOffMapReason } from '../../hooks/useOffMapReason';
import { useState, useEffect, useMemo, useRef, type ReactNode, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { timeAgo, jumps } from '../../i18n/format';
import { useMapStore } from '../../store/mapStore';
import { useAuth, formatRole, isAdminRole, isAllianceAdminRole } from '../../context/AuthContext';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { useCharacterLocation, useCharacterLocationCheckedAt } from '../../hooks/useCharacterLocation';
import { useSystemAlias } from '../../hooks/useSystemAlias';
import { useCanEdit } from '../../hooks/useCanEdit';
import { useCanEditContent } from '../../hooks/useCanEditContent';
import { useIsMapOwner } from '../../hooks/useIsMapOwner';
import { useCanCreateMaps, useCanManageAllianceMaps } from '../../hooks/useCanCreateMaps';
import { UserStatsModal } from './UserStatsModal';
import { GetMoreMapsModal } from './GetMoreMapsModal';
import { ConfirmModal } from './ConfirmModal';
import { CreateMapModal } from './CreateMapModal';
import { CopyMapModal } from './CopyMapModal';
import { ApiKeysModal } from './ApiKeysModal';
import { LanguageSwitcher } from './LanguageSwitcher';
import { CharacterSwitcher } from './CharacterSwitcher';
import { HeatmapMenu } from './HeatmapMenu';
import { ChainExitsMenu } from './ChainExitsMenu';
import { WhTypeChartModal } from './WhTypeChartModal';
import { KillLogPanel } from './KillLogPanel';
import { JumpPlannerModal } from './JumpPlannerModal';
import { DscanModal } from '../dscan/DscanModal';
import { useDscanRequest } from '../../desktop/scanPaste';
import { useProximityAlerts } from '../../hooks/useProximityAlerts';
import { useClickOutside } from '../../hooks/useClickOutside';
import { useUserSetting } from '../../hooks/useUserSetting';
import {
  DndContext, PointerSensor, useSensor, useSensors, closestCenter,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext, useSortable, arrayMove, rectSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowCounterClockwiseIcon,
  ChartBarIcon,
  ClockCountdownIcon,
  GearIcon,
  DiscordLogoIcon,
  DotsSixVerticalIcon,
  FootprintsIcon,
  GraphIcon,
  KeyIcon,
  LinkSimpleIcon,
  MapPinIcon,
  NavigationArrowIcon,
  ScanIcon,
  PlanetIcon,
  QuestionIcon,
  UsersThreeIcon,
  ClockCounterClockwiseIcon,
  ShieldStarIcon,
  SignOutIcon,
  SkullIcon,
  MegaphoneIcon,
  SlidersHorizontalIcon,
  WarningIcon,
  XCircleIcon,
} from '../../icons';
import type { Icon as PhosphorIcon } from '../../icons';
import { UpdateIndicator } from './UpdateIndicator';
import { OrgLogos } from './OrgLogos';
import { charPortrait, typeIcon } from '../../utils/eveImages';
import { DISCORD_INVITE_URL } from '../../data/links';
import { countPersonalMaps } from '../../utils/personalMaps';
import { systemDisplayName } from '../../utils/systemName';
import { useUiLayout } from '../../settings/layout';
import { ToolsMenu } from './ToolsMenu';
import { useReplayStore } from '../../store/replayStore';
import { useMapAccess } from '../../settings/access';
import { FleetTransitModal } from './FleetTransitModal';
import { OPEN_TOOL_EVENT, type ToolId } from '../../utils/toolEvents';

interface EveStatus {
  players:    number;
  serverUp:   boolean; // 200 from status endpoint
  esiOnline:  boolean; // fetch reached ESI at all
  nexumUp?:   boolean; // our own /api/ping answered
  // Round trips in ms, each the median of the last few checks (see pushSample).
  esiMs?:     number | null;
  nexumMs?:   number | null;
  esiSamples?:   number[];
  nexumSamples?: number[];
}

// Latency shown is the median of the last few checks. A single reading jumps
// around, and the first one after a quiet minute also pays for setting up the
// connection again.
const SAMPLES = 5;
function pushSample(prev: number[] | undefined, ms: number | null): number[] {
  return ms == null ? (prev ?? []) : [...(prev ?? []), Math.round(ms)].slice(-SAMPLES);
}
function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.floor(s.length / 2)]);
}

// Time one request. Null when it failed.
//
// Prefers the browser's own timing of the request: timing it ourselves also
// counts however long the page took to get back to us, which on a busy page
// (first load especially) can be more than the network. Same-origin requests
// time request-sent to first byte, leaving out connection setup; ESI doesn't
// allow that detail cross-origin, so it gets the whole fetch.
// The body is read here because the browser only files its timing once the
// response is complete.
//
// Only our own ping skips the cache. Safari turns a no-store fetch into extra
// request headers, which makes the cross-origin ESI call need a CORS preflight;
// ESI's status reply only lives 30s, so the minute poll never sees a stale one.
async function timed(url: string): Promise<{ ok: boolean; body: string; ms: number } | null> {
  const start = performance.now();
  try {
    const sameOrigin = url.startsWith('/');
    const res = await fetch(url, {
      cache: sameOrigin ? 'no-store' : 'default',
      signal: AbortSignal.timeout(10_000),
    });
    const fallback = performance.now() - start;
    const body = await res.text();
    const abs = new URL(url, location.href).href;
    const entry = (performance.getEntriesByName(abs, 'resource') as PerformanceResourceTiming[])
      .filter((e) => e.startTime >= start).pop();
    const ms = !entry ? fallback
      : entry.responseStart > 0 && entry.requestStart > 0 ? entry.responseStart - entry.requestStart
      : entry.duration > 0 ? entry.duration
      : fallback;
    return { ok: res.ok, body, ms };
  } catch {
    return null;
  }
}

// Cross-tab cache: when one tab polls ESI, the result is written to localStorage
// and all other tabs receive it via the `storage` event. Each tab still ticks
// every minute, but skips the network call if another tab has already populated
// a fresh value — so steady-state polling is one ESI call per minute total,
// not one per tab.
const STATUS_KEY = 'nexum.eveStatus';
const POLL_MS    = 60_000;

interface CachedStatus { value: EveStatus; at: number }

function readCache(): CachedStatus | null {
  try {
    const raw = localStorage.getItem(STATUS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedStatus;
    if (!parsed.value || typeof parsed.at !== 'number') return null;
    return parsed;
  } catch { return null; }
}

function writeCache(value: EveStatus) {
  try {
    localStorage.setItem(STATUS_KEY, JSON.stringify({ value, at: Date.now() } as CachedStatus));
  } catch { /* quota / private mode — ignore */ }
}

function useEveServerStatus(): EveStatus | null {
  const [status, setStatus] = useState<EveStatus | null>(() => readCache()?.value ?? null);

  useEffect(() => {
    let cancelled = false;

    async function tick() {
      const cached = readCache();
      if (cached && Date.now() - cached.at < POLL_MS) {
        if (!cancelled) setStatus(cached.value);
        return;
      }
      let serverUp  = false;
      let players   = 0;
      const [esi, nexum] = await Promise.all([
        timed('https://esi.evetech.net/latest/status/?datasource=tranquility'),
        timed('/api/ping'),
      ]);
      const esiOnline = esi != null;
      if (esi?.ok) {
        try {
          const data = JSON.parse(esi.body) as { players?: number };
          serverUp = true;
          players  = data.players ?? 0;
        } catch { /* garbled body: TQ state unknown, ESI still answered */ }
      }
      const nexumUp = nexum != null && nexum.ok;
      const esiSamples   = pushSample(cached?.value.esiSamples, esi?.ms ?? null);
      const nexumSamples = pushSample(cached?.value.nexumSamples, nexumUp ? nexum.ms : null);
      const value: EveStatus = {
        players, serverUp, esiOnline, nexumUp,
        esiMs: esiOnline ? median(esiSamples) : null,
        nexumMs: nexumUp ? median(nexumSamples) : null,
        esiSamples, nexumSamples,
      };
      writeCache(value);
      if (!cancelled) setStatus(value);
    }

    tick();
    const id = setInterval(tick, POLL_MS);

    // Other tabs writing to STATUS_KEY → fire `storage` event here
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STATUS_KEY || !e.newValue) return;
      try {
        const parsed = JSON.parse(e.newValue) as CachedStatus;
        if (!cancelled && parsed.value) setStatus(parsed.value);
      } catch { /* ignore malformed payloads */ }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      cancelled = true;
      clearInterval(id);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return status;
}

// "ESI: Online · 84 ms" -- the round trip from this browser, when we have one.
function withLatency(t: TFunction, status: string, ms: number | null | undefined): string {
  return ms == null ? status : `${status} · ${t('toolbar.latency', { ms })}`;
}

// Build the tooltip for the online-status dot. When ESI reports online we
// surface the TQ session-start timestamp + how long ago it was, so an
// orphan session ("online for 6 hours but I crashed at lunchtime") is
// instantly recognisable from the tooltip alone.
function onlineTooltip(t: TFunction, online: boolean | null, lastLoginIso: string | null): string {
  if (online === false) return t('toolbar.online.offline');
  if (online === null)  return t('toolbar.online.statusUnknown');
  if (!lastLoginIso)    return t('toolbar.online.onlineInEve');
  const ts = new Date(lastLoginIso);
  if (!Number.isFinite(ts.getTime())) return t('toolbar.online.onlineInEve');
  // DD-MM-YYYY HH:MM UTC matches the rest of the app's date display.
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${pad(ts.getUTCDate())}-${pad(ts.getUTCMonth() + 1)}-${ts.getUTCFullYear()} ${pad(ts.getUTCHours())}:${pad(ts.getUTCMinutes())} UTC`;
  return t('toolbar.online.onlineSince', { stamp, age: timeAgo(t, ts) });
}

// Compact "last checked" indicator: a clock icon whose tooltip carries the
// "checked Xs ago" text. Owns its own 5 s tick so the rest of the Toolbar
// doesn't re-render every five seconds along with it.
//
// It sits next to the system name, so it reports the LOCATION poll (10 s). It
// used to read the online-status poll's timestamp instead — a separate 30 s
// check — so a location refreshed seconds ago routinely read "checked 25s ago"
// and looked stale when it wasn't.
function CheckedAtIcon({ checkedAt }: { checkedAt: Date }) {
  const { t } = useTranslation();
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 5_000);
    return () => clearInterval(id);
  }, []);
  return (
    <span
      className="toolbar__checked-icon"
      data-tooltip={t('toolbar.checkedAgo', { time: timeAgo(t, checkedAt) })}
      aria-label={t('toolbar.checkedAgo', { time: timeAgo(t, checkedAt) })}
    >
      <ClockCountdownIcon size={12} weight="regular" />
    </span>
  );
}

// Every movable toolbar control, in default left-to-right order. Each id maps to
// a node built in the component below; the persisted layout is just a reordering
// of these ids, so two items can never occupy the same space — the flex row
// reflows and wraps instead of stacking. Conditional items (admin, proximity,
// account actions) simply drop out of the rendered list when absent.
const DEFAULT_TOOLBAR_ORDER = [
  'map', 'stats', 'proximity', 'tools', 'server', 'account',
  'actions',
];

// One movable toolbar item. The whole item is the drag handle (with a visible
// six-dot grip signalling it can be dragged); the 6px pointer activation
// distance (see the DndContext sensor) means a tap still clicks the control
// inside — only a press-and-move starts a reorder. Sortable transforms animate
// the other items out of the way, so nothing ever overlaps.
function SortableItem({ id, children }: { id: string; children: ReactNode }) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id });
  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    zIndex: isDragging ? 50 : undefined,
    opacity: isDragging ? 0.85 : undefined,
  };
  return (
    <div
      ref={setNodeRef}
      className={`toolbar__item${isDragging ? ' toolbar__item--dragging' : ''}`}
      style={style}
      {...listeners}
    >
      <span className="toolbar__item-grip" aria-hidden="true">
        <DotsSixVerticalIcon size={13} weight="bold" />
      </span>
      {children}
    </div>
  );
}


// A map's theme colour for an inline style: only ever a plain #rrggbb.
const safeHex = (v: unknown): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : 'transparent');

export function Toolbar() {
  const { t } = useTranslation();
  const mapName         = useMapStore((s) => s.map.name);
  const mapLocked       = useMapStore((s) => !!s.map.locked);
  const systemCount     = useMapStore((s) => s.map.systems.length);
  const mapSystems      = useMapStore((s) => s.map.systems);
  const requestCenterOnEveSystem = useMapStore((s) => s.requestCenterOnEveSystem);
  const connectionCount = useMapStore((s) => s.map.connections.length);
  const maps            = useMapStore((s) => s.maps);
  const maxMaps         = useMapStore((s) => s.maxMaps);
  const iskMapsEnabled  = useMapStore((s) => s.iskMapsEnabled);
  const openSettingsAt = useMapStore((s) => s.openSettingsAt);
  const maxCorpMaps     = useMapStore((s) => s.maxCorpMaps);
  const corpMapCount    = useMapStore((s) => s.corpMapCount);
  const maxAllianceMaps  = useMapStore((s) => s.maxAllianceMaps);
  const allianceMapCount = useMapStore((s) => s.allianceMapCount);
  const activeMapId     = useMapStore((s) => s.activeMapId);
  const setMapName      = useMapStore((s) => s.setMapName);
  const switchMap       = useMapStore((s) => s.switchMap);
  const requestFitView  = useMapStore((s) => s.requestFitView);
  const deleteMap       = useMapStore((s) => s.deleteMap);
  const leaveShare      = useMapStore((s) => s.leaveShare);
  const restoreShare    = useMapStore((s) => s.restoreShare);
  const mapOptionsOpen  = useMapStore((s) => s.mapOptionsOpen);
  const setMapOptionsOpen = useMapStore((s) => s.setMapOptionsOpen);
  const trackJumps      = useMapStore((s) => s.trackJumps);
  const setTrackJumps   = useMapStore((s) => s.setTrackJumps);

  // Personal-map cap counts only maps the caller OWNS. A map merely shared with
  // them (sharedWithMe) has a different owner and doesn't count server-side, so
  // exclude it here too — otherwise received shares wrongly eat into the cap and
  // disable "+ New Map" / "Copy".
  const atMapLimit      = countPersonalMaps(maps) >= maxMaps;
  const atCorpMapLimit  = corpMapCount >= maxCorpMaps;
  const { user, logout } = useAuth();
  const canEdit       = useCanEdit();
  const canEditContent = useCanEditContent();
  const isMapOwner    = useIsMapOwner();
  // A read-only corp map can't be copied (matches the server gate). Personal
  // maps are always content-editable, so this is true only for corp maps where
  // the user lacks an edit role.
  // A read-only member can't copy a corp/alliance map (the server 403s), so hide
  // the Copy action for those maps when the user lacks edit access.
  const readonlyCorpActive = (() => {
    const active = maps.find((m) => m.id === activeMapId);
    return !!active && (active.isCorpMap || active.isAllianceMap) && !canEditContent;
  })();
  // A map merely shared with you (map_shares grant, not your own / your org's) can't
  // be copied — only its owner may fork it. Hide the Copy action for those.
  const activeIsShared = !!maps.find((m) => m.id === activeMapId)?.sharedWithMe;
  // A map shared with this character specifically (not via corp/alliance) can be
  // dropped from their own list — gates the "Leave shared map" action below.
  const activeCanLeave = !!maps.find((m) => m.id === activeMapId)?.canLeaveShare;
  // Who may delete the active map, the same rules as the server: your own solo
  // maps whatever your role (anyone can make one), corp maps admins only,
  // alliance maps alliance admins only. It used to need full or admin for
  // everything, so pilots with lower roles could make solo maps but never
  // delete them.
  const activeMap = maps.find((m) => m.id === activeMapId);
  const activeCanDelete = !!activeMap && !activeMap.sharedWithMe && (
    activeMap.isAllianceMap ? (!!user && user.allianceMode && isAllianceAdminRole(user.role))
      : activeMap.isCorpMap ? (!!user && isAdminRole(user.role))
        : true
  );
  // Leaving an org-shared map records an opt-out server-side rather than
  // deleting the grant (which belongs to the whole corp). The map keeps coming
  // back in the payload flagged hiddenByMe, which is what lets the switcher
  // offer it back — and lets the owner see that someone left.
  const [showHidden, setShowHidden] = useState(false);
  // Only ever hide a map shared with you. Your own are deleted, and a personal
  // grant is properly left instead, which frees it on the owner's list.
  const activeCanHide = activeIsShared && !activeCanLeave
    && !maps.find((m) => m.id === activeMapId)?.hiddenByMe;
  // A hidden map that is somehow still active must stay listed, or the
  // switcher would show nothing selected.
  const visibleMaps = useMemo(
    () => maps.filter((m) => !m.hiddenByMe || m.id === activeMapId),
    [maps, activeMapId],
  );
  const hiddenMaps = useMemo(
    () => maps.filter((m) => m.hiddenByMe && m.id !== activeMapId),
    [maps, activeMapId],
  );
  const canManageMaps = useCanCreateMaps();
  const canManageAllianceMaps = useCanManageAllianceMaps();
  // Corp maps exist under corp OR alliance mode (a corp inside the alliance).
  const canCorpCreate     = (!!user?.corpMode || !!user?.allianceMode) && canManageMaps;
  const canAllianceCreate = canManageAllianceMaps;
  const atAllianceMapLimit = allianceMapCount >= maxAllianceMaps;
  // No creatable option = every scope the user could make is unavailable or
  // full: personal slots full AND corp blocked AND alliance blocked. Gates the
  // single "+ New Map" action.
  const noCreateOption = atMapLimit
    && (!canCorpCreate || atCorpMapLimit)
    && (!canAllianceCreate || atAllianceMapLimit);
  const { online, lastLogin } = useOnlineStatus(!!user);
  const locCheckedAt = useCharacterLocationCheckedAt();
  // The character THIS TAB acts as: the per-tab pinned character (a routeOrigin
  // override) when set, else the session-active character. The avatar, name and
  // you-are-here follow it; the role badge stays on the session identity below.
  // The character THIS TAB acts as: the per-tab pinned character, else the tab's
  // own (session-active) character — resolved to an explicit users.id so the
  // name/avatar always match the location (which is now resolved by the same id).
  const actingCharId = useMapStore((s) => s.routeOrigin?.charId ?? null) ?? user?.id ?? null;
  const actingChar = actingCharId != null ? (user?.characters?.find((c) => c.id === actingCharId) ?? null) : null;
  // Ship + live system come from the same poll that drives passive location
  // tracking, so no extra ESI traffic — we just surface fields already on hand.
  // After the acting-character rework this poll already reports the acting char.
  const { ship, system: liveSystem, online: locOnline } = useCharacterLocation();
  const aliasName = useSystemAlias();
  // What to show next to the avatar: the live system when the pilot is online
  // in EVE, otherwise the last known system from the acting character's profile
  // (falling back to the session user when no pin is set).
  const shownSystem = (locOnline && liveSystem?.name) ? liveSystem.name : (actingChar ? actingChar.lastKnownSystemName : (user?.lastKnownSystem?.name ?? null));
  const shownSystemIsLast = !(locOnline && liveSystem?.name);
  const shownSystemEveId = (locOnline && liveSystem?.eveSystemId) ? liveSystem.eveSystemId : (actingChar ? actingChar.lastKnownSystemId : (user?.lastKnownSystem?.id ?? null));
  // Clicking the system centres the map on it — but only when it's actually on
  // the current map.
  const shownSystemOnMap = shownSystemEveId != null && mapSystems.some((s) => s.eveSystemId === shownSystemEveId);
  // Display-only: show the per-map alias when this system has one (real name
  // still drives centring via shownSystemEveId).
  const shownSystemDisplay = aliasName(shownSystem);
  // Why your system isn't on this map, for the tooltip (the map shows it too).
  const offMap = useOffMapReason();
  const eveStatus = useEveServerStatus();
  const [showMaps, setShowMaps]   = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [showGetMore, setShowGetMore] = useState(false);
  const [showCopy, setShowCopy] = useState(false);
  // New layout: the open map's settings live in their own window, opened here.
  const [uiLayout] = useUiLayout();
  const setMapConfigOpen = useMapStore((s) => s.setMapConfigOpen);
  const [showKeys, setShowKeys] = useState(false);
  const [showWhChart, setShowWhChart] = useState(false);
  const [showKillLog, setShowKillLog] = useState(false);
  const [showJumpPlanner, setShowJumpPlanner] = useState(false);
  const [showDscan, setShowDscan] = useState(false);
  const fleetTransit = useMapStore((s) => s.fleetTransit);
  // History replay: the same people as the map's history (owner, org admins).
  const { canShare } = useMapAccess();
  // A d-scan copied in EVE (desktop app) opens the analyser with it filled in;
  // a newer copy replaces it (the key remounts the modal).
  const dscanReq = useDscanRequest();
  const closeDscan = () => { setShowDscan(false); dscanReq.clear(); };
  // Cmd/Ctrl+K can open a tool too (utils/toolEvents.ts).
  useEffect(() => {
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<ToolId>).detail;
      if (id === 'whchart') setShowWhChart(true);
      else if (id === 'kills') setShowKillLog(true);
      else if (id === 'jumpplanner') setShowJumpPlanner(true);
      else if (id === 'dscan') setShowDscan(true);
      else if (id === 'fleet') useMapStore.getState().openFleetTransit();
      else if (id === 'replay') { const m = useMapStore.getState().activeMapId; if (m) void useReplayStore.getState().open(m); }
    };
    window.addEventListener(OPEN_TOOL_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_TOOL_EVENT, onOpen);
  }, []);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [leaveConfirm, setLeaveConfirm] = useState(false);
  const mapSwitcherRef = useRef<HTMLDivElement>(null);
  useClickOutside(showMaps, mapSwitcherRef, () => setShowMaps(false));

  // The proximity hook is mounted here (not inside the chip) so it keeps firing
  // the browser notification + beep on threshold crossings even when the chip
  // itself is hidden — the chip is only a visual item that drops out of the
  // toolbar when there's no in-zone threat.
  const { nearest: nearestThreat, threshold: threatThreshold } = useProximityAlerts();

  // Per-user, cross-device toolbar layout: a saved ORDER of item ids. Storing an
  // order (not x/y positions) means the flex row simply reflows — items can be
  // moved anywhere but can never overlap. Empty = the default order.
  const [savedOrder, setSavedOrder] = useUserSetting<string[]>('nexum.toolbar.order', []);
  const atDefaultLayout = savedOrder.length === 0;
  const resetLayout = () => setSavedOrder([]);

  const dragSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = fullOrder.indexOf(active.id as string);
    const to   = fullOrder.indexOf(over.id as string);
    if (from < 0 || to < 0) return;
    setSavedOrder(arrayMove(fullOrder, from, to));
  };

  async function handleDeleteMap() {
    if (!activeMapId) return;
    await deleteMap(activeMapId);
  }

  async function handleLeaveShare() {
    if (!activeMapId) return;
    await leaveShare(activeMapId);
  }

  // Nearest-threat chip: null unless an in-zone threat exists (the user's
  // threshold gates both the alert and the chip). Built here from the lifted
  // hook so it can be an independently movable item.
  const proximityNode: ReactNode = (nearestThreat && nearestThreat.jumps <= threatThreshold)
    ? (() => {
        const { label, Icon }: { label: string; Icon: PhosphorIcon } =
          nearestThreat.kind === 'incursion'   ? { label: t('toolbar.proximity.incursion'),  Icon: WarningIcon } :
          nearestThreat.kind === 'insurgency'  ? { label: t('toolbar.proximity.insurgency'), Icon: SkullIcon } :
          nearestThreat.kind === 'hostile-sov' ? { label: t('toolbar.proximity.hostileSov'), Icon: XCircleIcon } :
          nearestThreat.kind === 'intel'       ? { label: t('toolbar.proximity.intel'),      Icon: MegaphoneIcon } :
          { label: t('toolbar.proximity.threat'), Icon: QuestionIcon };
        const content = (
          <>
            <span className="toolbar__proximity-icon"><Icon size={14} weight="bold" /></span>
            <span className="toolbar__proximity-text">
              {nearestThreat.jumps === 0 ? 'IN' : jumps(t, nearestThreat.jumps)} - {label}
            </span>
          </>
        );
        // The threat's system on the open map: click to centre on it and
        // select it. Otherwise just the warning.
        const node = mapSystems.find((s) => s.eveSystemId === nearestThreat.systemId);
        return node ? (
          <button
            type="button"
            className="toolbar__proximity toolbar__proximity--alert toolbar__proximity--clickable tooltip-right"
            data-tooltip={t('toolbar.centerOnSystem', { system: systemDisplayName(node) })}
            // Own the pointer so a click that moves a little isn't read as a
            // reorder of the toolbar item (which swallows the click). The grip
            // still drags it.
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              useMapStore.getState().selectSystem(node.id);
              requestCenterOnEveSystem(nearestThreat.systemId);
            }}
          >
            {content}
          </button>
        ) : (
          <span
            className="toolbar__proximity toolbar__proximity--alert tooltip-right"
            data-tooltip={t('toolbar.proximity.closest', { label: label.toLowerCase() })}
          >
            {content}
          </span>
        );
      })()
    : null;

  const showAdmin = !!user && (user.canViewReports || (isAdminRole(user.role) && (user.corpMode || user.allianceMode)));

  // Each movable item's content, keyed by id. Items that evaluate to null are
  // simply not rendered (and not persisted in the order).
  const items: Record<string, ReactNode> = {
    map: (
      <div className="toolbar__group">
        <div className="toolbar__map-switcher" ref={mapSwitcherRef} data-tour="maps">
          <button
            className="toolbar__map-name-btn"
            onClick={() => setShowMaps((v) => !v)}
            title={t('toolbar.switchMap')}
          >
            {(() => {
              const active = maps.find((m) => m.id === activeMapId);
              if (!active) return null;
              if (active.sharedWithMe) {
                return (
                  <span
                    className="toolbar__map-type toolbar__map-type--shared"
                    data-tooltip={active.ownerName ? t('toolbar.sharedBy', { name: active.ownerName }) : undefined}
                  >
                    {t('toolbar.mapType.shared')}
                  </span>
                );
              }
              if (active.isAllianceMap) {
                return <span className="toolbar__map-type toolbar__map-type--alliance">{t('toolbar.mapType.alliance')}</span>;
              }
              if (active.isCorpMap) {
                return <span className="toolbar__map-type toolbar__map-type--corp">{t('toolbar.mapType.corp')}</span>;
              }
              if (!user?.corpMode && !user?.allianceMode) return null;
              return <span className="toolbar__map-type toolbar__map-type--solo">{t('toolbar.mapType.solo')}</span>;
            })()}
            {mapName || t('toolbar.noMap')}
            <span className="toolbar__caret">▾</span>
          </button>

          {mapLocked && (
            <span
              className="toolbar__locked-chip"
              data-tooltip={t('toolbar.lockedTooltip')}
            >
              <span className="toolbar__locked-icon">🔒</span>
              {t('toolbar.locked')}
            </span>
          )}

          {showMaps && (
            <div className="map-dropdown">
              {[...visibleMaps].sort((a, b) => {
                // Tier ordering: own personal → corp → alliance → shared-with-me.
                // Inside a tier, alphabetical by name.
                const tier = (m: typeof a) => m.sharedWithMe ? 3 : m.isAllianceMap ? 2 : m.isCorpMap ? 1 : 0;
                const aTier = tier(a), bTier = tier(b);
                if (aTier !== bTier) return aTier - bTier;
                return a.name.localeCompare(b.name);
              }).map((m) => (
                <button
                  key={m.id}
                  className={`map-dropdown__item${m.id === activeMapId ? ' map-dropdown__item--active' : ''}`}
                  onClick={async () => { setShowMaps(false); await switchMap(m.id); requestFitView(); }}
                >
                  {m.sharedWithMe
                    ? <span className="map-dropdown__badge map-dropdown__badge--shared">{t('toolbar.mapType.shared')}</span>
                    : (user?.corpMode || user?.allianceMode) && !m.isCorpMap && !m.isAllianceMap
                      ? <span className="map-dropdown__badge map-dropdown__badge--solo">{t('toolbar.mapType.solo')}</span>
                      : null}
                  {!m.sharedWithMe && m.isAllianceMap && <span className="map-dropdown__badge map-dropdown__badge--alliance">{t('toolbar.mapType.alliance')}</span>}
                  {!m.sharedWithMe && m.isCorpMap && <span className="map-dropdown__badge map-dropdown__badge--corp">{t('toolbar.mapType.corp')}</span>}
                  {m.locked    && <span className="map-dropdown__badge map-dropdown__badge--lock">🔒</span>}
                  {m.theme?.seeds && (
                    <span className="map-dropdown__theme" aria-hidden="true"
                      style={{ background: `linear-gradient(90deg, ${safeHex(m.theme.seeds.primary)} 50%, ${safeHex(m.theme.seeds.highlight)} 50%)` }} />
                  )}
                  {m.name}
                  {/* Whose map this is. Only for shares: on your own maps the
                      owner is you, and on corp/alliance maps the badge already
                      says who it belongs to. */}
                  {m.sharedWithMe && m.ownerName && (
                    <span className="map-dropdown__owner">{m.ownerName}</span>
                  )}
                </button>
              ))}
              <div className="map-dropdown__divider" />
              {uiLayout === 'new' && (
                <button
                  className="map-dropdown__item map-dropdown__item--action"
                  onClick={() => { setShowMaps(false); setMapConfigOpen(true); }}
                >
                  {t('settingsUi.mapSettings')}
                </button>
              )}
              <span
                className={`map-dropdown__new-wrap${noCreateOption ? ' map-dropdown__new-wrap--disabled' : ''}`}
                data-disabled-reason={noCreateOption ? t('toolbar.mapLimitReached') : undefined}
              >
                <button
                  className="map-dropdown__item map-dropdown__item--action"
                  onClick={() => { setShowMaps(false); setShowCreate(true); }}
                  disabled={noCreateOption}
                >
                  {t('toolbar.newMap')}
                </button>
              </span>
              {/* Only once they've actually run out, and only where the
                  deployment offers it (unrestricted installs). */}
              {iskMapsEnabled && atMapLimit && (
                <button
                  className="map-dropdown__item map-dropdown__item--action"
                  onClick={() => { setShowMaps(false); setShowGetMore(true); }}
                >
                  {t('toolbar.getMoreMaps')}
                </button>
              )}
              {!readonlyCorpActive && !activeIsShared && (
                <span
                  className={`map-dropdown__new-wrap${atMapLimit ? ' map-dropdown__new-wrap--disabled' : ''}`}
                  data-disabled-reason={atMapLimit ? t('toolbar.mapLimitReached') : undefined}
                >
                  <button
                    className="map-dropdown__item map-dropdown__item--action"
                    onClick={() => { setShowMaps(false); setShowCopy(true); }}
                    disabled={atMapLimit}
                  >
                    {t('toolbar.copyThisMap')}
                  </button>
                </span>
              )}
              {activeCanDelete && maps.length > 1 && (
                <button className="map-dropdown__item map-dropdown__item--danger" onClick={() => { setShowMaps(false); setDeleteConfirm(true); }}>
                  {t('toolbar.deleteThisMap')}
                </button>
              )}
              {activeCanLeave && (
                <button className="map-dropdown__item map-dropdown__item--danger" onClick={() => { setShowMaps(false); setLeaveConfirm(true); }}>
                  {t('toolbar.leaveThisMap')}
                </button>
              )}
              {activeCanHide && (
                <button
                  className="map-dropdown__item map-dropdown__item--danger"
                  data-tooltip={t('toolbar.hideThisMapHint')}
                  onClick={() => { setShowMaps(false); void handleLeaveShare(); }}
                >
                  {t('toolbar.hideThisMap')}
                </button>
              )}
              {hiddenMaps.length > 0 && (
                <>
                  <div className="map-dropdown__divider" />
                  <button
                    className="map-dropdown__item map-dropdown__item--action"
                    onClick={() => setShowHidden((v) => !v)}
                  >
                    {t('toolbar.hiddenMaps', { count: hiddenMaps.length })}
                  </button>
                  {showHidden && hiddenMaps.map((m) => (
                    <button
                      key={m.id}
                      className="map-dropdown__item map-dropdown__item--hidden"
                      onClick={() => void restoreShare(m.id)}
                      data-tooltip={t('toolbar.unhideMapHint')}
                    >
                      {m.name}
                      <span className="map-dropdown__owner">{t('toolbar.unhideMap')}</span>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>

        <div className="toolbar__option">
          <label className="toolbar__option-label" htmlFor="map-name">{t('toolbar.name')}</label>
          <input
            id="map-name"
            className="toolbar__map-name"
            value={mapName}
            // As wide as the name, not a fixed ~20 characters: a short name
            // left a gap that pushed the top bar onto two lines. (CSS
            // field-sizing does this where supported; size is the fallback.)
            size={Math.max(4, Math.min(32, mapName.length + 1))}
            onChange={(e) => setMapName(e.target.value)}
            // Let the field own its pointer (caret / text selection) without the
            // surrounding item reading the drag as a reorder.
            onPointerDown={(e) => e.stopPropagation()}
            spellCheck={false}
            readOnly={!canEdit || !isMapOwner}
          />
        </div>
      </div>
    ),

    stats: (
      <div className="toolbar__stats">
        <span className="toolbar__stat" data-tooltip={t('toolbar.totalSystems')}>
          <PlanetIcon size={16} weight="regular" />
          <span className="toolbar__stat-count">{systemCount}</span>
        </span>
        <span className="toolbar__stat" data-tooltip={t('toolbar.totalConnections')}>
          <LinkSimpleIcon size={16} weight="regular" />
          <span className="toolbar__stat-count">{connectionCount}</span>
        </span>
      </div>
    ),

    proximity: proximityNode,

    // All the explicit action buttons travel together as one movable block.
    tools: (
      <div className="toolbar__group" data-tour="tools">
        <a
          className="toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent"
          href="/help/"
          data-tour="help"
          target="_blank"
          rel="noopener noreferrer"
          data-tooltip={t('toolbar.help')}
          aria-label={t('toolbar.help')}
        >
          <QuestionIcon size={18} weight="regular" />
        </a>


        {uiLayout === 'new' ? (
          <ToolsMenu items={[
            { id: 'whchart', label: t('whChart.title'), icon: <GraphIcon size={16} weight="regular" />, onClick: () => setShowWhChart(true) },
            { id: 'kills', label: t('killLog.title'), icon: <SkullIcon size={16} weight="regular" />, onClick: () => setShowKillLog(true) },
            { id: 'jumpplanner', label: t('jumpPlanner.title'), icon: <NavigationArrowIcon size={16} weight="regular" />, onClick: () => setShowJumpPlanner(true) },
            { id: 'dscan', label: t('dscan.title'), icon: <ScanIcon size={16} weight="regular" />, onClick: () => setShowDscan(true) },
            { id: 'fleet', label: t('fleetTransit.title'), icon: <UsersThreeIcon size={16} weight="regular" />, onClick: () => useMapStore.getState().openFleetTransit() },
            ...(canShare ? [{ id: 'replay', label: t('replay.title'), icon: <ClockCounterClockwiseIcon size={16} weight="regular" />, onClick: () => { const m = useMapStore.getState().activeMapId; if (m) void useReplayStore.getState().open(m); } }] : []),
          ]} />
        ) : (
          <>
          <button
            className="toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent"
            onClick={() => setShowWhChart(true)}
            data-tour="whchart"
            data-tooltip={t('whChart.tooltip')}
            aria-label={t('whChart.title')}
          >
            <GraphIcon size={18} weight="regular" />
          </button>

          <button
            className="toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent"
            onClick={() => setShowKillLog(true)}
            data-tour="kills"
            data-tooltip={t('killLog.tooltip')}
            aria-label={t('killLog.title')}
          >
            <SkullIcon size={18} weight="regular" />
          </button>

          <button
            className="toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent"
            onClick={() => setShowJumpPlanner(true)}
            data-tour="jumpplanner"
            data-tooltip={t('jumpPlanner.title')}
            aria-label={t('jumpPlanner.title')}
          >
            <NavigationArrowIcon size={18} weight="regular" />
          </button>

          <button
            className="toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent"
            onClick={() => setShowDscan(true)}
            data-tour="dscan"
            data-tooltip={t('dscan.title')}
            aria-label={t('dscan.title')}
          >
            <ScanIcon size={18} weight="regular" />
          </button>
          </>
        )}

        {/* Layout switch. Lives here rather than in the sidebar's display
            options: those are set once, whereas people flip this back and
            forth while deciding which layout suits them. */}

        <HeatmapMenu />

        <ChainExitsMenu />

        <button
          className={`toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent${mapOptionsOpen ? ' toolbar__toggle--on' : ''}`}
          onClick={() => setMapOptionsOpen(!mapOptionsOpen)}
          data-tour="mapoptions"
          aria-pressed={mapOptionsOpen}
          data-tooltip={t(uiLayout === 'new' ? 'settingsUi.mapTools' : 'toolbar.mapOptions')}
          aria-label={t(uiLayout === 'new' ? 'settingsUi.mapTools' : 'toolbar.mapOptions')}
        >
          <SlidersHorizontalIcon size={18} weight="regular" />
        </button>

      </div>
    ),

    server: (
      <div className="toolbar__server-status">
        <div
          className="toolbar__server-row"
          data-tooltip={
            eveStatus == null ? t('toolbar.checking') :
            eveStatus.serverUp ? t('toolbar.tqOnline') : t('toolbar.tqOffline')
          }
        >
          <span
            className={`toolbar__status-dot${
              eveStatus == null ? '' :
              eveStatus.serverUp ? ' toolbar__status-dot--on' : ' toolbar__status-dot--off'
            }`}
          />
          <span className="toolbar__server-label">TQ</span>
          {eveStatus?.serverUp && (
            <span className="toolbar__player-count">
              {eveStatus.players.toLocaleString()}
            </span>
          )}
        </div>
        <div
          className="toolbar__server-row"
          data-tooltip={
            eveStatus == null ? t('toolbar.checking') :
            eveStatus.esiOnline ? withLatency(t, t('toolbar.esiOnline'), eveStatus.esiMs) : t('toolbar.esiOffline')
          }
        >
          <span
            className={`toolbar__status-dot${
              eveStatus == null ? '' :
              eveStatus.esiOnline ? ' toolbar__status-dot--on' : ' toolbar__status-dot--off'
            }`}
          />
          <span className="toolbar__server-label">ESI</span>
        </div>
        <div
          className="toolbar__server-row"
          data-tooltip={
            eveStatus?.nexumUp == null ? t('toolbar.checking') :
            eveStatus.nexumUp ? withLatency(t, t('toolbar.nexumOnline'), eveStatus.nexumMs) : t('toolbar.nexumOffline')
          }
        >
          <span
            className={`toolbar__status-dot${
              eveStatus?.nexumUp == null ? '' :
              eveStatus.nexumUp ? ' toolbar__status-dot--on' : ' toolbar__status-dot--off'
            }`}
          />
          <span className="toolbar__server-label">Nexum</span>
        </div>
      </div>
    ),

    account: user ? (
      <div className="toolbar__user" data-tour="pilot">
        <span
          className={`toolbar__online-dot${online === true ? ' toolbar__online-dot--on' : online === false ? ' toolbar__online-dot--off' : ''}`}
          title={onlineTooltip(t, online, lastLogin)}
        />
        <img
          className="toolbar__avatar"
          src={charPortrait(actingChar?.characterId ?? user!.characterId, 64)}
          alt={actingChar?.characterName ?? user!.characterName}
        />
        {ship && (
          <span
            className="toolbar__ship-wrap"
            data-tooltip={ship.shipName && ship.shipName !== ship.typeName
              ? `${ship.typeName} — ${ship.shipName}`
              : ship.typeName}
          >
            <img
              className="toolbar__ship"
              src={typeIcon(ship.typeId, 64)}
              alt={ship.typeName}
            />
          </span>
        )}
        <div className="toolbar__char-info">
          <span className="toolbar__char-name">
            {actingChar?.characterName ?? user!.characterName}
            {/* Role only matters in a restricted (corp/alliance) deployment —
                in solo deployments every user is implicitly admin of their own
                maps, so the badge just adds noise. */}
            {(user.corpMode || user.allianceMode) && (
              <span
                className={`role-badge role-badge--${user.role}`}
                title={t('toolbar.role', { role: formatRole(user.role) })}
              >
                {formatRole(user.role)}
              </span>
            )}
          </span>
          <div className="toolbar__char-sub">
            {shownSystem && (shownSystemOnMap ? (
              <button
                type="button"
                className="toolbar__char-system toolbar__char-system--clickable"
                data-tooltip={t('toolbar.centerOnSystem', { system: shownSystemDisplay })}
                onClick={() => { if (shownSystemEveId != null) requestCenterOnEveSystem(shownSystemEveId); }}
              >
                <MapPinIcon size={11} weight="fill" />
                {shownSystemDisplay}
              </button>
            ) : (
              <span
                className="toolbar__char-system"
                data-tooltip={shownSystemIsLast ? t('toolbar.lastKnownSystem')
                  : offMap ? `${t('offMap.title', { system: offMap.system.name })} ${t(`offMap.${offMap.reason}`)}`
                  : t('toolbar.currentSystem')}
              >
                <MapPinIcon size={11} weight="fill" />
                {shownSystemDisplay}
              </span>
            ))}
            {locCheckedAt != null && <CheckedAtIcon checkedAt={new Date(locCheckedAt)} />}
          </div>
        </div>
        <CharacterSwitcher />
      </div>
    ) : null,

    // Language, API keys and sign-out travel together as one movable block.
    actions: user ? (
      <div className="toolbar__group">
        {/* Everything about the PILOT lives here — who they are, what they can
            reach, and how they want the app arranged — leaving the other group
            for tools that act on the open map. */}
        {showAdmin && (
          <button
            className="toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent"
            onClick={() => { window.location.hash = '#/admin/users'; }}
            data-tooltip={t('toolbar.admin')}
            aria-label={t('toolbar.admin')}
          >
            <ShieldStarIcon size={18} weight="regular" />
          </button>
        )}
        <button
          className="toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent"
          onClick={() => setShowStats(true)}
          data-tooltip={t('toolbar.userStats')}
          aria-label={t('toolbar.userStats')}
        >
          <ChartBarIcon size={18} weight="regular" />
        </button>
        <a
          className="toolbar__toggle toolbar__toggle--prominent toolbar__discord"
          href={DISCORD_INVITE_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-tooltip={t('actions.joinDiscord')}
          aria-label={t('actions.joinDiscord')}
        >
          <DiscordLogoIcon size={18} weight="fill" color="#5865F2" />
          <span>{t('toolbar.discord')}</span>
        </a>
        <button
          className="toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent"
          onClick={() => openSettingsAt(null)}
          data-tour="settings"
          data-tooltip={t('mapSidebar.settings')}
          aria-label={t('mapSidebar.settings')}
        >
          <GearIcon size={18} weight="regular" />
        </button>
        <button
          className={`toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent${trackJumps ? ' toolbar__toggle--on' : ''}`}
          onClick={() => setTrackJumps(!trackJumps)}
          data-tour="trackjumps"
          aria-pressed={trackJumps}
          aria-label={trackJumps ? t('toolbar.trackJumpsOn') : t('toolbar.trackJumpsOff')}
          data-tooltip={trackJumps
            ? t('toolbar.trackJumpsTooltipOn')
            : t('toolbar.trackJumpsTooltipOff')}
        >
          <FootprintsIcon size={18} weight="regular" />
          <span className={`toolbar__toggle-led${trackJumps ? ' toolbar__toggle-led--on' : ' toolbar__toggle-led--off'}`} />
        </button>
        <LanguageSwitcher compact />
        <button
          className="toolbar__toggle toolbar__toggle--icon"
          onClick={() => { if (!user.externalApiDisabled) setShowKeys(true); }}
          aria-disabled={user.externalApiDisabled || undefined}
          style={user.externalApiDisabled ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
          data-tooltip={user.externalApiDisabled ? t('apiKeys.disabled') : t('apiKeys.title')}
          aria-label={user.externalApiDisabled ? t('apiKeys.disabled') : t('apiKeys.title')}
        >
          <KeyIcon size={18} weight="regular" />
        </button>
        <button
          className="toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent"
          onClick={logout}
          data-tooltip={t('toolbar.signOut')}
          aria-label={t('toolbar.signOut')}
        >
          <SignOutIcon size={18} weight="regular" />
        </button>
      </div>
    ) : null,
  };

  // The full known ordering: saved order first (any stale ids that no longer
  // exist are dropped), then any items the user hasn't placed yet appended in
  // default order — so a newly-added control shows up without wiping the layout.
  const fullOrder = [
    ...savedOrder.filter((id) => DEFAULT_TOOLBAR_ORDER.includes(id)),
    ...DEFAULT_TOOLBAR_ORDER.filter((id) => !savedOrder.includes(id)),
  ];
  // Only items that actually render this pass participate in the sortable list.
  const renderOrder = fullOrder.filter((id) => items[id] != null);

  return (
    <>
    <header className="toolbar toolbar--free">
      {/* Fixed brand anchor — always top-left, never draggable. */}
      <div className="toolbar__brand">
        <img className="toolbar__logo" src="/screen.png" alt="Nexum" />
        <OrgLogos className="toolbar__org-logos" size={26} />
      </div>

      <DndContext sensors={dragSensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={renderOrder} strategy={rectSortingStrategy}>
          {renderOrder.map((id) => (
            <SortableItem key={id} id={id}>{items[id]}</SortableItem>
          ))}
        </SortableContext>
      </DndContext>

      <UpdateIndicator />

      {user && !atDefaultLayout && (
        <button
          className="toolbar__toggle toolbar__toggle--icon toolbar__reset-layout"
          onClick={resetLayout}
          data-tooltip={t('toolbar.resetLayout')}
          aria-label={t('toolbar.resetLayout')}
        >
          <ArrowCounterClockwiseIcon size={16} weight="regular" />
        </button>
      )}
    </header>

    {showStats && <UserStatsModal onClose={() => setShowStats(false)} />}
    {showCreate && <CreateMapModal onClose={() => setShowCreate(false)} />}
    {showGetMore && <GetMoreMapsModal onClose={() => setShowGetMore(false)} />}
    {showCopy && <CopyMapModal onClose={() => setShowCopy(false)} />}
    {showKeys && <ApiKeysModal onClose={() => setShowKeys(false)} />}
    {showWhChart && <WhTypeChartModal onClose={() => setShowWhChart(false)} />}
    {showKillLog && <KillLogPanel onClose={() => setShowKillLog(false)} />}
    {showJumpPlanner && <JumpPlannerModal onClose={() => setShowJumpPlanner(false)} />}
    {(showDscan || dscanReq.text !== null) && (
      <DscanModal key={dscanReq.seq} onClose={closeDscan} initialText={dscanReq.text ?? undefined} />
    )}
    {fleetTransit && <FleetTransitModal key={fleetTransit.to ?? ''} />}
    {deleteConfirm && (
      <ConfirmModal
        message={t('toolbar.deleteMapConfirm', { name: mapName })}
        onCancel={() => setDeleteConfirm(false)}
        onConfirm={async () => {
          setDeleteConfirm(false);
          await handleDeleteMap();
        }}
      />
    )}
    {leaveConfirm && (
      <ConfirmModal
        message={t('toolbar.leaveMapConfirm', { name: mapName })}
        onCancel={() => setLeaveConfirm(false)}
        onConfirm={async () => {
          setLeaveConfirm(false);
          await handleLeaveShare();
        }}
      />
    )}
    </>
  );
}
