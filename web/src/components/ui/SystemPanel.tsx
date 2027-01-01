import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useSovData } from '../../hooks/useSovData';
import { useSovHub } from '../../hooks/useSovHub';
import { useNow30s } from '../../hooks/useNow30s';
import { hoursMins } from '../../i18n/format';
import { useSystemInfo } from '../../hooks/useSystemInfo';
import { setDestination, addWaypoint } from '../../api/waypoint';
import { useSendToStore } from '../../store/sendToStore';
import { useIntelStore } from '../../store/intelStore';
import { useAccountLocations } from '../../hooks/useAccountLocations';
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useMapStore } from '../../store/mapStore';
import { CLASS_COLORS, CLASS_LABELS, EFFECT_LABELS, EFFECT_MODIFIERS } from '../../data/wormholes';
import { useWormholeTypes } from '../../hooks/useWormholeTypes';
import { whDestClass } from '../../utils/whDest';
import { SIDE_KEY, clampSide, readSideWidth } from '../../utils/panelSideWidth';
import { DraggableCard } from './DraggableCard';
import { FloatingPanel, type PanelGeometry } from './FloatingPanel';
import { FLOATING_KEY, useLastSystemId, usePinnedPanels } from './pinnedPanels';
import { useUserSetting } from '../../hooks/useUserSetting';
import { MERGE_ANOMALIES_KEY } from '../../settings/pieces/panels';
import {
  clampColumnCount, bucketIntoColumns, movePane, reorderWithinColumn, columnOf,
  equalWeights, normaliseWeights, resizeWeights,
  type ColumnMap,
} from '../../utils/panelColumns';
import { SquaresFourIcon, XIcon, CopyIcon, UsersThreeIcon, CrosshairIcon } from '../../icons';
import { PanelVisibilityModal } from './PanelVisibilityModal';
import { SignaturePane } from './SignaturePane';
import { AnomalyPane } from './AnomalyPane';
import { StructuresPane } from './StructuresPane';
import { NpcStationsPane } from './NpcStationsPane';
import { NotesEditor } from './NotesEditor';
import { KillboardPane } from './KillboardPane';
import { ActivityPane } from './ActivityPane';
import { PvpPane } from './PvpPane';
import { useStandings, type ContactKind } from '../../hooks/useStandings';
import { toast } from '../../utils/toastStore';
import { useScopeHeld } from '../../hooks/useScopeHeld';
import { promptForScope } from '../../utils/scopePrompt';
import { truesecColor } from '../../utils/truesec';
import { systemDisplayName } from '../../utils/systemName';
import { useIncursions, findIncursion } from '../../hooks/useIncursions';
import { useInsurgency, findInsurgency } from '../../hooks/useInsurgency';
import { useCanEditContent } from '../../hooks/useCanEditContent';
import { useShareMode } from '../../context/ShareModeContext';
import { DscanSystemList } from '../dscan/DscanSystemList';
import { useCustomIntel } from '../../hooks/useCustomIntel';
import { resolveIntelColor, resolveIntelLabel } from '../../utils/intelColors';
import { WHTypeInfo } from './WHTypeInfo';
import { Tooltip } from './Tooltip';
import styles from './SystemPanel.module.css';

/**
 * One chip in the "In chain:" digest. Owns its own hover state and renders
 * the modifier-list tooltip via portal so it can escape the system panel's
 * `overflow: hidden` and not get clipped.
 */
function ChainEffectChip({
  name, effect, isCurrent, onClick,
}: {
  name: string;
  effect: keyof typeof EFFECT_MODIFIERS;
  isCurrent: boolean;
  onClick: () => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  function onEnter() {
    if (!ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ top: r.bottom + 6, left: r.left + r.width / 2 });
  }
  function onLeave() { setPos(null); }

  return (
    <>
      <span
        ref={ref}
        className={`sys-info__chain-fx__chip${isCurrent ? ' sys-info__chain-fx__chip--current' : ''}`}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
        onClick={onClick}
      >
        {EFFECT_LABELS[effect]} <span className="sys-info__chain-fx__sys">({name})</span>
      </span>
      {pos && createPortal(
        <div
          className="sys-info__chain-fx__tip"
          style={{ top: pos.top, left: pos.left }}
        >
          {EFFECT_MODIFIERS[effect].map((m) => (
            <span
              key={m.label}
              className={m.good ? 'sys-info__chain-fx__tip-good' : 'sys-info__chain-fx__tip-bad'}
            >
              {m.good ? '▲' : '▼'} {m.label}
            </span>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

function FlashingSkull({ color }: { color: string }) {
  const [dim, setDim] = useState(false);
  useEffect(() => {
    const id = setInterval(() => setDim((v) => !v), 700);
    return () => clearInterval(id);
  }, []);
  return (
    <text x="27" y="31" textAnchor="middle" fontSize="14" fill={color} opacity={dim ? 0.15 : 1}>
      ☠
    </text>
  );
}


// Per-section collapse state for the system-info sections, persisted
// per-device (like the panel height) so a user's preferred layout sticks.
const COLLAPSE_PREFIX = 'nexum.sysinfo.collapse.';
function useSectionCollapse(id: string): [boolean, () => void] {
  const key = COLLAPSE_PREFIX + id;
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(key) === '1');
  const toggle = () => setCollapsed((c) => {
    const next = !c;
    localStorage.setItem(key, next ? '1' : '0');
    return next;
  });
  return [collapsed, toggle];
}

// A system-info section whose body collapses under a clickable label. The
// header stays visible (with a caret) so the section can be reopened; an
// optional `headerExtra` rides alongside the label (e.g. the sov refresh
// button).
function InfoSection({
  id, title, headerExtra, children,
}: {
  id: string;
  title: string;
  headerExtra?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [collapsed, toggle] = useSectionCollapse(id);
  return (
    <div className={styles.section}>
      <div className={styles.sectionLabel}>
        <button
          type="button"
          className={styles.sectionToggle}
          onClick={toggle}
          aria-expanded={!collapsed}
        >
          <span className={styles.sectionCaret}>{collapsed ? '▸' : '▾'}</span>
          {title}
        </button>
        {headerExtra}
      </div>
      {!collapsed && children}
    </div>
  );
}

const HEIGHT_KEY = 'nexum.panelHeight';
const WIDTH_KEY  = 'nexum.panelInfoWidth';
const COLLAPSE_KEY = 'nexum.panelInfoCollapsed';
const MIN_H      = 80;
const DEFAULT_H  = 300;
// System-info column width: the previous fixed 400px is the max; users can drag
// it narrower down to a still-readable minimum, and the panel-stack fills the
// space freed up (or the whole panel when the column is fully collapsed).
const MIN_W      = 280;
// Raised from 400 (the old fixed width, which had become the ceiling, so the
// column could only ever be dragged NARROWER). Widening takes space from the
// pane stack, so it pulls against the column feature rather than with it --
// that is the user's trade to make.
const MAX_W      = 640;
const DEFAULT_W  = 400;

function clampWidth(v: number) {
  return Math.min(MAX_W, Math.max(MIN_W, v));
}

// Classes for which a Dotlan #npc_delta map is meaningful. Wormhole and
// Drifter systems get no link — dotlan has those pages but no NPC data.
const DOTLAN_CLASSES = new Set(['HS', 'LS', 'NS', 'Thera', 'Pochven']);
// anoik.is covers J-space only: the numbered classes, the shattered C13s,
// Thera and the Drifter systems (which carry J-codes too). Pochven is
// Triglavian rather than wormhole space, so it has no page there.
const ANOIKIS_CLASSES = new Set(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C13', 'Thera', 'Drifter']);

function clamp(v: number) {
  return Math.min(Math.floor(window.innerHeight * 0.85), Math.max(MIN_H, v));
}


export function SystemPanel() {
  const { t } = useTranslation();
  const whTypes = useWormholeTypes();
  // Anomalies shown inside the signatures pane (Settings > System panel).
  const [mergeAnomsRaw] = useUserSetting<boolean>(MERGE_ANOMALIES_KEY, false);
  const mergeAnoms = mergeAnomsRaw === true;
  const panelTitle: Record<string, string> = {
    notes:       t('panel.notes'),
    signatures:  mergeAnoms ? t('panel.sigsAndAnoms') : t('panel.signatures'),
    anomalies:   t('panel.anomalies'),
    structures:  t('panel.structures'),
    npcStations: t('panel.npcStations'),
    killboard:   t('panel.killboard'),
    activity:    t('panel.activity'),
    pvp:         t('panel.pvp'),
  };
  const systems          = useMapStore((s) => s.map.systems);
  const connections      = useMapStore((s) => s.map.connections);
  const selectedSystemId = useMapStore((s) => s.selectedSystemId);
  const panelOrder       = useMapStore((s) => s.panelOrder);
  // Which panes are switched off. Stored as the HIDDEN set so a pane added in a
  // later release shows up for everyone rather than being silently missing.
  const [hiddenPanesRaw, setHiddenPanes] = useUserSetting<string[]>('nexum.systemPanel.hidden', []);
  const hiddenPanes = useMemo(
    () => new Set(Array.isArray(hiddenPanesRaw) ? hiddenPanesRaw : []),
    [hiddenPanesRaw],
  );
  const togglePane = (id: string) =>
    setHiddenPanes((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    });
  // How many parallel columns the stack is split into, and which column each
  // pane sits in. Default 1 and {} -- the layout that shipped, so nothing moves
  // for anyone who does not turn this on. The count is SET in Map Options; this
  // only reads it.
  const [colCountRaw] = useUserSetting<number>('nexum.systemPanel.columns', 1);
  const [paneColumns, setPaneColumns] = useUserSetting<ColumnMap>('nexum.panelColumns', {});
  const [panesOpen, setPanesOpen] = useState(false);
  const updateSystem     = useMapStore((s) => s.updateSystem);
  const selectSystem     = useMapStore((s) => s.selectSystem);
  const setPanelOrder    = useMapStore((s) => s.setPanelOrder);
  const canEdit          = useCanEditContent();
  const { isShareMode }  = useShareMode();
  const activeMapId      = useMapStore((s) => s.activeMapId);
  // Per-category share-mode flags. Defaults are FALSE so a missing field
  // (older share payload, or a pre-flags map state) errs on hiding.
  const shareIncludesSigs       = useMapStore((s) => s.map.shareIncludeSigs       === true);
  const shareIncludesNotes      = useMapStore((s) => s.map.shareIncludeNotes      === true);
  const shareIncludesStructures = useMapStore((s) => s.map.shareIncludeStructures === true);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  // Undocked (floating) panels: id -> {x,y,w,h}, persisted per user. `topFloat`
  // is the last-focused floating window, lifted above the others.
  const [floatingPanels, setFloatingPanels] = useUserSetting<Record<string, PanelGeometry>>(FLOATING_KEY, {});
  // Last geometry each pane had while undocked, kept after it is redocked so
  // popping it out again restores the window you had sized rather than the
  // default 460x320 every time.
  const [lastFloatGeo, setLastFloatGeo] = useUserSetting<Record<string, PanelGeometry>>('nexum.floatingPanelsLast', {});
  const [topFloat, setTopFloat] = useState<string | null>(null);
  // Nothing selected but a pane is pinned: only the pinned panes show, for the
  // last system selected (App keeps this panel mounted for them).
  const [pinnedIds, togglePin] = usePinnedPanels();
  const lastSystemId = useLastSystemId();
  const floatsOnly = !selectedSystemId;
  const shownId = selectedSystemId ?? lastSystemId;

  const [height, setHeight] = useState(() => {
    const v = localStorage.getItem(HEIGHT_KEY);
    return v ? clamp(parseInt(v, 10)) : DEFAULT_H;
  });
  const heightRef = useRef(height);

  // Side-by-side layout: the panel becomes a column beside the map instead of a
  // row beneath it. Only the docked panel moves — the workspace sidebar keeps
  // its own left/right setting, and floating panes are unaffected.
  const sideBySide = useMapStore((st) => st.panelSideBySide);
  // Side-by-side is a narrow right-hand strip (460px by default, 320 floor), so
  // splitting it would leave both halves unreadable. One column there, always.
  const colCount = sideBySide ? 1 : clampColumnCount(colCountRaw);
  const [storedWeights, setStoredWeights] = useUserSetting<number[]>('nexum.panelColumns.widths', []);
  const colWeights = normaliseWeights(storedWeights, colCount);
  const colsRef = useRef<HTMLDivElement | null>(null);

  const requestFitView = useMapStore((st) => st.requestFitView);
  const [sideWidth, setSideWidth] = useState(readSideWidth);
  const sideWidthRef = useRef(sideWidth);

  // React Flow keeps its old viewport when the container changes shape, so the
  // map has to be told to refit when the split flips.
  useEffect(() => { requestFitView(); }, [sideBySide, requestFitView]);

  const [infoWidth, setInfoWidth] = useState(() => {
    const v = localStorage.getItem(WIDTH_KEY);
    return v ? clampWidth(parseInt(v, 10)) : DEFAULT_W;
  });
  const infoWidthRef = useRef(infoWidth);

  const [infoCollapsed, setInfoCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === '1');
  const toggleInfoCollapsed = () => setInfoCollapsed((c) => {
    const next = !c;
    localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
    return next;
  });

  const [waypointStatus, setWaypointStatus] = useState<'idle' | 'ok' | 'err'>('idle');

  const sys       = systems.find((s) => s.id === shownId);
  const sov       = useSovData(sys?.eveSystemId ?? null);
  const standings = useStandings();
  const esiSys    = useSystemInfo(sys?.eveSystemId ?? null);
  const incursions   = useIncursions();
  const insurgencies = useInsurgency();
  const [customIntel] = useCustomIntel();

  // The selected system's chain: every system reachable from it by following
  // (non-broken) connections. The "In chain" digest is scoped to this so it
  // shows only systems actually linked to the selected one — not every effect
  // system that merely sits on the same map.
  const chainIds = useMemo(() => {
    const seen = new Set<string>();
    if (!selectedSystemId) return seen;
    const adj = new Map<string, string[]>();
    const link = (a: string, b: string) => {
      const arr = adj.get(a);
      if (arr) arr.push(b); else adj.set(a, [b]);
    };
    for (const c of connections) {
      if (c.broken) continue; // a collapsed hole no longer links its ends
      link(c.sourceId, c.targetId);
      link(c.targetId, c.sourceId);
    }
    const queue = [selectedSystemId];
    seen.add(selectedSystemId);
    while (queue.length) {
      const id = queue.pop()!;
      for (const n of adj.get(id) ?? []) if (!seen.has(n)) { seen.add(n); queue.push(n); }
    }
    return seen;
  }, [connections, selectedSystemId]);

  // Shown only with more than one character on the account.
  const hasAlts = useAccountLocations().byChar.size > 0;

  if (!sys) return null;
  const incursion  = findIncursion(incursions, sys.eveSystemId);
  const insurgency = findInsurgency(insurgencies, sys.eveSystemId);
  const intelColor = resolveIntelColor(sys.intel, customIntel);
  const intelLabel = resolveIntelLabel(sys.intel, customIntel, t);

  const setWaypoint = (clearOtherWaypoints: boolean) => {
    if (!sys.eveSystemId) return;
    // Shared helper toasts the outcome; we also flash the button state here.
    const req = clearOtherWaypoints
      ? setDestination(sys.eveSystemId, sys.name)
      : addWaypoint(sys.eveSystemId, sys.name);
    req
      .then(() => { setWaypointStatus('ok'); setTimeout(() => setWaypointStatus('idle'), 2000); })
      .catch(() => { setWaypointStatus('err'); setTimeout(() => setWaypointStatus('idle'), 2000); });
  };

  // Each column is its own sortable list, so a drag only ever reorders within
  // one. The new sequence is written back into the slots that column already
  // occupied in panelOrder, which leaves the other columns untouched.
  const handleDragEnd = (columnIds: string[]) => (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const next = reorderWithinColumn(panelOrder, columnIds, String(active.id), String(over.id));
    if (next !== panelOrder) setPanelOrder(next);
  };

  const onResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    // Row mode drags the top edge (height); column mode drags the left edge
    // (width). Same handle, same idiom, different axis.
    const startY = e.clientY;
    const startX = e.clientX;
    const startH = heightRef.current;
    const startW = sideWidthRef.current;

    const onMove = (ev: MouseEvent) => {
      if (sideBySide) {
        const next = clampSide(startW + (startX - ev.clientX));
        sideWidthRef.current = next;
        setSideWidth(next);
        return;
      }
      const next = clamp(startH + (startY - ev.clientY));
      heightRef.current = next;
      setHeight(next);
    };

    const onUp = () => {
      if (sideBySide) localStorage.setItem(SIDE_KEY, String(sideWidthRef.current));
      else localStorage.setItem(HEIGHT_KEY, String(heightRef.current));
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  // Horizontal drag on the divider between the system-info column and the
  // panel-stack: widen/narrow the info column (clamped MIN_W..MAX_W); the
  // stack flexes to fill whatever's left.
  const onColResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = infoWidthRef.current;

    const onMove = (ev: MouseEvent) => {
      const next = clampWidth(startW + (ev.clientX - startX));
      infoWidthRef.current = next;
      setInfoWidth(next);
    };

    const onUp = () => {
      localStorage.setItem(WIDTH_KEY, String(infoWidthRef.current));
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  const cards: Record<string, React.ReactNode> = {
    notes: (
      <NotesEditor
        value={sys.notes}
        onChange={(v) => updateSystem(sys.id, { notes: v }, { skipUndo: true })}
        readOnly={!canEdit || isShareMode}
      />
    ),
    // Merged: the anomalies list under the signatures, in the one pane. Guests
    // on a share link get no anomalies either way (see shareVisible).
    signatures:  mergeAnoms && !isShareMode ? (
      <>
        <SignaturePane systemId={sys.id} />
        <div className="panel-merged__anoms">
          <div className="panel-merged__heading">{t('panel.anomalies')}</div>
          <AnomalyPane systemId={sys.id} />
        </div>
      </>
    ) : <SignaturePane systemId={sys.id} />,
    anomalies:   <AnomalyPane systemId={sys.id} />,
    structures:  <StructuresPane systemId={sys.id} />,
    npcStations: <NpcStationsPane eveSystemId={sys.eveSystemId} />,
    killboard:   <KillboardPane eveSystemId={sys.eveSystemId} />,
    activity:    <ActivityPane eveSystemId={sys.eveSystemId} />,
    pvp:         <PvpPane eveSystemId={sys.eveSystemId} />,
  };

  // Whether each pane still renders in share mode (guests only see the
  // categories the owner opted into at link time).
  const shareVisible = (id: string): boolean => {
    // Merged into the signatures pane: no pane of its own, docked or floating.
    if (id === 'anomalies' && mergeAnoms) return false;
    if (!isShareMode) return true;
    if (id === 'notes')      return shareIncludesNotes;
    if (id === 'structures') return shareIncludesStructures;
    if (id === 'signatures') return shareIncludesSigs;
    // Anomalies aren't embedded in the share payload yet — always empty for a
    // guest, so hide the pane for now.
    if (id === 'anomalies')  return false;
    return true;
  };

  // Panes popped out into floating windows: id -> geometry. A floating pane is
  // removed from the docked stack and shown as its own window; redocking clears
  // it. Order in the dock still comes from panelOrder, so a redocked pane
  // returns to its place.
  const undock = (id: string) => setFloatingPanels((prev) => {
    if (prev[id]) return prev;
    const n = Object.keys(prev).length;
    const remembered = lastFloatGeo[id];
    // Reopen at the size and place it was last used, clamped so a window saved
    // on a bigger screen can't come back off the edge of a smaller one.
    let geo = { x: 140 + n * 28, y: 120 + n * 28, w: 460, h: 320 };
    if (remembered) {
      // Size first, then position against THAT size — clamping the corner
      // against a fixed margin instead would let a window as wide as the
      // screen still open 1560px in, with most of itself off the right edge.
      const w = Math.max(240, Math.min(remembered.w, window.innerWidth));
      const h = Math.max(160, Math.min(remembered.h, window.innerHeight));
      geo = {
        w, h,
        x: Math.max(0, Math.min(remembered.x, window.innerWidth  - w)),
        y: Math.max(0, Math.min(remembered.y, window.innerHeight - h)),
      };
    }
    return { ...prev, [id]: geo };
  });
  const redock = (id: string) => {
    if (pinnedIds.includes(id)) togglePin(id); // back in the dock: no longer pinned
    redockGeo(id);
  };
  const redockGeo = (id: string) => setFloatingPanels((prev) => {
    // Remember where and how big it was before it goes away, so the next
    // undock is not back to square one.
    if (prev[id]) setLastFloatGeo((last) => ({ ...last, [id]: prev[id] }));
    const next = { ...prev };
    delete next[id];
    return next;
  });
  const commitGeo = (id: string, g: PanelGeometry) => {
    setFloatingPanels((prev) => ({ ...prev, [id]: g }));
    setLastFloatGeo((last) => ({ ...last, [id]: g }));
  };

  // Docked (stacked) panes = order minus anything floating, minus share-hidden.
  const dockedIds = panelOrder
    .filter((id) => !floatingPanels[id])
    .filter(shareVisible)
    .filter((id) => !hiddenPanes.has(id));
  // Floating panes that are still valid ids and share-visible.
  // Hidden also means hidden when popped out — otherwise switching a pane off
  // would leave its floating window on screen with no way to reach it.
  const floatingIds = Object.keys(floatingPanels)
    .filter((id) => cards[id] && shareVisible(id) && !hiddenPanes.has(id))
    .filter((id) => !floatsOnly || pinnedIds.includes(id));
  // A pinned pane names its system: it can be showing one that isn't selected.
  const sysLabel = sys.alias || sys.name;

  const columnsOfIds = bucketIntoColumns(dockedIds, paneColumns, colCount);

  // Only the columns that actually render, each keeping its real index: an
  // empty column is skipped, so a divider can sit between columns 0 and 2.
  const renderedCols = columnsOfIds
    .map((ids, col) => ({ ids, col }))
    .filter((c) => c.ids.length > 0);


  // Drag a divider: the two columns either side share their combined width,
  // everything else holds still. Weights rather than pixels, so the split
  // survives the panel and the window being resized.
  const startColResize = (left: number, right: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const base = colWeights;
    const cols = colsRef.current?.children ?? null;
    // Width of the pair as drawn right now, which is what the pointer delta is
    // measured against.
    const boxes = cols ? [...cols].filter((el) => el.classList.contains('panel-stack__col')) : [];
    const li = renderedCols.findIndex((c) => c.col === left);
    const ri = renderedCols.findIndex((c) => c.col === right);
    const pairPx = (boxes[li]?.getBoundingClientRect().width ?? 0)
                 + (boxes[ri]?.getBoundingClientRect().width ?? 0);

    const move = (ev: PointerEvent) =>
      setStoredWeights(resizeWeights(base, left, right, ev.clientX - startX, pairPx));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const moveColumn = (id: string, dir: -1 | 1) => {
    setPaneColumns((prev) => movePane(prev, id, columnOf(id, prev, colCount) + dir, colCount));
  };

  return (
    <>
    {!floatsOnly && (
    <aside
      className={`system-panel${sideBySide ? ' system-panel--side' : ''}`}
      style={sideBySide ? { width: sideWidth } : { height }}
    >
      <div className="system-panel__resize-handle" onMouseDown={onResizeMouseDown} />

      {/* Everything below the rail scrolls together. In column mode this
          div is the scroller, so the rail (a sibling, pinned to the panel)
          can't scroll out of reach; stacked, it's display:contents and has
          no effect at all. */}
      <div className="system-panel__scroll">

        {infoCollapsed ? (
          <button
            type="button"
            className="system-panel__expand"
            onClick={toggleInfoCollapsed}
            title={t('systemPanel.expandInfo')}
          >
            {sideBySide ? '\u2304' : '\u203A'}
          </button>
        ) : (
        <>
        <div className="system-panel__left" style={sideBySide ? undefined : { width: infoWidth }}>
          <div className="system-panel__header">
            <h2 className="system-panel__title">
              {sys.alias?.trim()
                ? <>{sys.alias.trim()} <span className="system-panel__real-name">({sys.name})</span></>
                : (sys.name || t('systemPanel.unknownSystem'))}
            </h2>
            <div className="system-panel__actions">
              {/* Copies the REAL name, never the alias: this is here to be
                  pasted into the game's search or into chat, where a local
                  nickname means nothing to anyone. */}
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  navigator.clipboard.writeText(sys.name)
                    .then(() => toast.success(t('systemPanel.nameCopied', { name: sys.name })))
                    .catch(() => toast.error(t('systemPanel.copyFailed')));
                }}
                title={t('systemPanel.copyName')}
                aria-label={t('systemPanel.copyName')}
              >
                <CopyIcon size={14} weight="regular" />
              </button>
              {sys.eveSystemId && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => useIntelStore.getState().open(sys.eveSystemId!, sys.name)}
                  title={t('intel.open')}
                  aria-label={t('intel.open')}
                >
                  <CrosshairIcon size={14} weight="regular" />
                </button>
              )}
              {sys.eveSystemId && !isShareMode && (
                <>
                  <button
                    type="button"
                    className={`sys-btn${waypointStatus === 'ok' ? ' sys-btn--ok' : waypointStatus === 'err' ? ' sys-btn--err' : ''}`}
                    onClick={() => setWaypoint(true)}
                    title={t('waypoint.setDestination')}
                  >
                    {t('waypoint.setDestination')}
                  </button>
                  <button
                    type="button"
                    className={`sys-btn${waypointStatus === 'ok' ? ' sys-btn--ok' : waypointStatus === 'err' ? ' sys-btn--err' : ''}`}
                    onClick={() => setWaypoint(false)}
                    title={t('waypoint.addWaypoint')}
                  >
                    {t('systemPanel.addWaypointBtn')}
                  </button>
                  {hasAlts && (
                    <button
                      type="button"
                      className="sys-btn"
                      onClick={() => useSendToStore.getState().open(sys.eveSystemId!, sys.name)}
                      title={t('waypoint.sendTo')}
                      aria-label={t('waypoint.sendTo')}
                    >
                      <UsersThreeIcon size={14} weight="regular" />
                    </button>
                  )}
                </>
              )}
            </div>
            {/* Collapse caret pinned to the panel's top-right corner, independent
                of the Set Destination / Waypoint buttons (which wrap below). */}
            <button type="button" className="icon-btn system-panel__collapse" onClick={toggleInfoCollapsed} title={t('systemPanel.collapseInfo')}>{sideBySide ? '\u2303' : '\u2039'}</button>
            {/* Dismiss the panel entirely. Collapsing only folds the info column
                away and leaves the panel in place, so without this the only way
                out was to click another system — the panel could be narrowed but
                never actually closed. */}
            <button
              type="button"
              className="icon-btn system-panel__close"
              onClick={() => selectSystem(null)}
              title={t('actions.close')}
              aria-label={t('actions.close')}
            >
              <XIcon size={14} weight="bold" />
            </button>
          </div>

          <div className={styles.info}>
            <div className={styles.headline}>
              <span className={styles.badge} style={{ color: CLASS_COLORS[sys.systemClass] }}>
                {CLASS_LABELS[sys.systemClass]}
              </span>
              {esiSys?.securityStatus != null && (
                <span className={styles.truesec} style={{ color: truesecColor(esiSys.securityStatus) }}>
                  {esiSys.securityStatus.toFixed(1)}
                </span>
              )}
              {sys.effect !== 'none' && (
                <span className={styles.effect}>{EFFECT_LABELS[sys.effect]}</span>
              )}
              {/* Current intel tag — only rendered when the user has actually
                  set one. Pulls colour + label from the same resolver used by
                  the node border + right-click menu so all three stay in
                  sync if the user edits a custom intel definition. */}
              {sys.intel && intelLabel && (
                <span className={styles.intel} style={{ borderColor: intelColor ?? '#445' }}>
                  <span className={styles.intelSwatch} style={{ background: intelColor ?? '#445' }} />
                  {intelLabel}
                </span>
              )}
            </div>

            {(() => {
              const chainEffects = systems.filter((s) => s.effect !== 'none' && chainIds.has(s.id));
              if (chainEffects.length === 0) return null;
              return (
                <div className="sys-info__chain-fx">
                  <span className="sys-info__chain-fx__label">{t('systemPanel.inChain')}</span>
                  {chainEffects.map((s) => (
                    <ChainEffectChip
                      key={s.id}
                      name={systemDisplayName(s)}
                      effect={s.effect}
                      isCurrent={s.id === sys.id}
                      onClick={() => selectSystem(s.id)}
                    />
                  ))}
                </div>
              );
            })()}

            {incursion && (
              <div className={`${styles.section} sys-info__incursion`}>
                <div className={styles.sectionLabel}>{t('systemPanel.incursion')}</div>
                <div className={styles.incursionCard}>
                  {incursion.factionLogoUrl && (
                    <img className={styles.incursionLogo} src={incursion.factionLogoUrl} alt={incursion.factionName} />
                  )}
                  <div className={styles.incursionDetail}>
                    <span className={styles.incursionFaction}>{incursion.factionName}</span>
                    <div className={styles.incursionMeta}>
                      <span className={`${styles.incursionState} ${
                        incursion.state === 'established' ? styles.incursionStateEstablished
                          : incursion.state === 'mobilizing' ? styles.incursionStateMobilizing
                          : incursion.state === 'withdrawing' ? styles.incursionStateWithdrawing
                          : ''
                      }`}>
                        {incursion.state === 'established' ? t('systemPanel.incursionState.established')
                          : incursion.state === 'mobilizing' ? t('systemPanel.incursionState.mobilizing')
                          : incursion.state === 'withdrawing' ? t('systemPanel.incursionState.withdrawing')
                          : incursion.state.charAt(0).toUpperCase() + incursion.state.slice(1)}
                      </span>
                      {incursion.isStaging && <span className={styles.incursionStaging}>{t('systemPanel.staging')}</span>}
                      {incursion.hasBoss && <span className={styles.incursionBoss}>{t('systemPanel.bossPresent')}</span>}
                    </div>
                    <div className={styles.incursionInfluence}>
                      <div className={styles.incursionBarTrack}>
                        <div className={styles.incursionBar} style={{ width: `${Math.round(incursion.influence * 100)}%` }} />
                      </div>
                      <span className={styles.incursionPct}>{t('systemPanel.influence', { pct: Math.round(incursion.influence * 100) })}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {insurgency && (
              <div className={styles.section}>
                <div className={styles.sectionLabel}>{t('systemPanel.insurgency', { faction: insurgency.factionName })}</div>
                <div className={styles.insurgencyRings}>
                  {[
                    { label: t('systemPanel.corruption'),  pct: insurgency.corruptionPct,  stage: insurgency.corruptionState,  color: '#4ade80', icon: '☣' },
                    { label: t('systemPanel.suppression'), pct: insurgency.suppressionPct, stage: insurgency.suppressionState, color: '#c8d0e0', icon: '⊕' },
                  ].map(({ label, pct, stage, color, icon }) => {
                    const R = 22;
                    const circ = 2 * Math.PI * R;
                    const fill = (pct / 100) * circ;
                    return (
                      <div key={label} className={styles.insurgencyRingCell}>
                        <svg className={styles.insurgencySvg} viewBox="0 0 54 54">
                          <circle cx="27" cy="27" r={R} fill="#0d1421" stroke="#1a2535" strokeWidth="4" />
                          <circle
                            cx="27" cy="27" r={R}
                            fill="none"
                            stroke={color}
                            strokeWidth="4"
                            strokeDasharray={`${fill} ${circ - fill}`}
                            strokeDashoffset={circ / 4}
                            strokeLinecap="round"
                            style={{ transition: 'stroke-dasharray 0.4s ease' }}
                          />
                          {icon === '☠' ? (
                            <FlashingSkull color={color} />
                          ) : (
                            <text x="27" y="31" textAnchor="middle" fontSize="14" fill={color}>
                              {icon}
                            </text>
                          )}
                        </svg>
                        <div className={styles.insurgencyRingInfo}>
                          <span className={styles.insurgencyRingLabel}>{label}</span>
                          <span className={styles.insurgencyRingStage} style={{ color }}>{t('systemPanel.stage', { stage })}</span>
                          <span className={styles.insurgencyRingPct}>{Math.round(pct)}%</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {sys.effect !== 'none' && EFFECT_MODIFIERS[sys.effect].length > 0 && (
              <div className={styles.section}>
                <div className={styles.sectionLabel}>{t('systemPanel.systemEffects')}</div>
                <div className={styles.effectMods}>
                  {EFFECT_MODIFIERS[sys.effect].map(({ label, good }) => (
                    <span key={label} className={`${styles.effectMod} ${good ? styles.effectModGood : styles.effectModBad}`}>
                      {good ? '▲' : '▼'} {label}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {sys.statics.length > 0 && (
              <div className={styles.section}>
                <div className={styles.sectionLabel}>{t('systemPanel.statics')}</div>
                <div className={styles.row}>
                  {sys.statics.map((s) => {
                    const dest = whDestClass(s, whTypes);
                    return (
                      <WHTypeInfo key={s} code={s}>
                        <span className={styles.staticChip}>
                          {s}
                          {dest && (
                            <span className={styles.staticDest} style={{ color: CLASS_COLORS[dest] }}>
                              {dest}
                            </span>
                          )}
                        </span>
                      </WHTypeInfo>
                    );
                  })}
                </div>
              </div>
            )}

            {(sys.regionName || sys.npcType || esiSys?.constellationName) && (
              <InfoSection id="location" title={t('systemPanel.location')}>
                <div className={styles.kvGrid}>
                  {sys.regionName    && <><span className={styles.kvKey}>{t('systemPanel.region')}</span><span className={styles.kvVal}>{sys.regionName}</span></>}
                  {esiSys?.constellationName && <><span className={styles.kvKey}>{t('systemPanel.constellation')}</span><span className={styles.kvVal}>{esiSys.constellationName}</span></>}
                  {sys.npcType       && <><span className={styles.kvKey}>{t('systemPanel.npc')}</span><span className={styles.kvVal}>{sys.npcType}</span></>}
                </div>
              </InfoSection>
            )}

            {esiSys && (esiSys.sunType || esiSys.planetCount > 0 || esiSys.moonCount > 0 || esiSys.beltCount > 0 || esiSys.stargateCount > 0) && (
              <InfoSection id="celestials" title={t('systemPanel.celestials')}>
                {esiSys.sunType && (
                  <div className={styles.sun} title={t('systemPanel.sunType')}>
                    <span className={`${styles.celestialIcon} ${styles.celestialIconSun}`}>☀</span>
                    <span>{esiSys.sunType}</span>
                  </div>
                )}
                <div className={styles.celestials}>
                  {esiSys.planetCount > 0 && (
                    <div className={styles.celestial}>
                      <span className={styles.celestialIcon}>◎</span>
                      <span>{esiSys.planetCount}</span>
                      <span className={styles.celestialLabel}>{t('systemPanel.planets', { count: esiSys.planetCount })}</span>
                    </div>
                  )}
                  {esiSys.moonCount > 0 && (
                    <div className={styles.celestial}>
                      <span className={styles.celestialIcon}>○</span>
                      <span>{esiSys.moonCount}</span>
                      <span className={styles.celestialLabel}>{t('systemPanel.moons', { count: esiSys.moonCount })}</span>
                    </div>
                  )}
                  {esiSys.beltCount > 0 && (
                    <div className={styles.celestial}>
                      <span className={styles.celestialIcon}>⁂</span>
                      <span>{esiSys.beltCount}</span>
                      <span className={styles.celestialLabel}>{t('systemPanel.belts', { count: esiSys.beltCount })}</span>
                    </div>
                  )}
                  {esiSys.stargateCount > 0 && (
                    <div className={styles.celestial}>
                      <span className={styles.celestialIcon}>⬡</span>
                      <span>{esiSys.stargateCount}</span>
                      <span className={styles.celestialLabel}>{t('systemPanel.gates', { count: esiSys.stargateCount })}</span>
                    </div>
                  )}
                </div>
              </InfoSection>
            )}

            {sov && (sov.alliance || sov.corp || sov.faction) && (
              <InfoSection
                id="sov"
                title={t('systemPanel.sovereignty')}
                headerExtra={<StandingsRefreshButton standings={standings} />}
              >
              <div className={styles.sovBlock}>
                {sov.alliance && sov.allianceId !== undefined && (
                  <div className={`${styles.row} ${styles.sov}`}>
                    <img className={styles.sovLogo} src={sov.alliance.logoUrl} alt={sov.alliance.name} />
                    <div className={styles.sovText}>
                      <span className={styles.sovLabel}>{t('systemPanel.alliance')}</span>
                      <span className={styles.sovName}>{sov.alliance.name}</span>
                      <span className={styles.sovTicker}>[{sov.alliance.ticker}]</span>
                    </div>
                    <StandingsBadges
                      standings={standings}
                      kind="alliance"
                      id={sov.allianceId}
                    />
                  </div>
                )}
                {sov.corp && sov.corporationId !== undefined && (
                  <div className={`${styles.row} ${styles.sov}`}>
                    <img className={styles.sovLogo} src={sov.corp.logoUrl} alt={sov.corp.name} />
                    <div className={styles.sovText}>
                      <span className={styles.sovLabel}>{t('systemPanel.corp')}</span>
                      <span className={styles.sovName}>{sov.corp.name}</span>
                      <span className={styles.sovTicker}>[{sov.corp.ticker}]</span>
                    </div>
                    <StandingsBadges
                      standings={standings}
                      kind="corporation"
                      id={sov.corporationId}
                    />
                  </div>
                )}
                {sov.faction && (
                  <div className={`${styles.row} ${styles.sov}`}>
                    <img className={styles.sovLogo} src={sov.faction.logoUrl} alt={sov.faction.name} />
                    <div className={styles.sovText}>
                      <span className={styles.sovLabel}>{t('systemPanel.faction')}</span>
                      <span className={styles.sovName}>{sov.faction.name}</span>
                    </div>
                  </div>
                )}
                {/* Only alliances hold sov hubs; faction warfare space has none. */}
                {sov.alliance && <SovHubRows eveSystemId={sys.eveSystemId} />}
              </div>
              </InfoSection>
            )}

            {/* Scans pinned here from the toolbar's d-scan analyser. Not in
                share mode: listing them needs a session. */}
            {sys.eveSystemId && activeMapId && !isShareMode && (
              <InfoSection id="dscans" title={t('dscan.systemSection')}>
                <DscanSystemList mapId={activeMapId} eveSystemId={sys.eveSystemId} />
              </InfoSection>
            )}

            {(sys.name || sys.eveSystemId) && (
              <InfoSection id="links" title={t('systemPanel.links')}>
                <div className={styles.links}>
                  {/* Dotlan only needs the name. K-space goes to the NPC-delta
                      map (uses Region + System); j-space and unlinked systems
                      fall back to the plain /system/<name> URL. */}
                  {sys.name && DOTLAN_CLASSES.has(sys.systemClass) && sys.regionName && (
                    <Tooltip label={t('systemPanel.openNpcDelta')} placement="right">
                      <a
                        href={`https://evemaps.dotlan.net/map/${encodeURIComponent(sys.regionName.replace(/ /g, '_'))}/${encodeURIComponent(sys.name.replace(/ /g, '_'))}#npc_delta`}
                        target="_blank"
                        rel="noreferrer"
                        className={styles.extLink}
                      >
                        <img src="/vendor/dotlan.ico" alt="Dotlan" className={styles.extIcon} loading="lazy" />
                      </a>
                    </Tooltip>
                  )}
                  {sys.name && !(DOTLAN_CLASSES.has(sys.systemClass) && sys.regionName) && (
                    <Tooltip label={t('systemPanel.openDotlan')} placement="right">
                      <a
                        href={`https://evemaps.dotlan.net/system/${encodeURIComponent(sys.name.replace(/ /g, '_'))}`}
                        target="_blank"
                        rel="noreferrer"
                        className={styles.extLink}
                      >
                        <img src="/vendor/dotlan.ico" alt="Dotlan" className={styles.extIcon} loading="lazy" />
                      </a>
                    </Tooltip>
                  )}
                  {sys.name && ANOIKIS_CLASSES.has(sys.systemClass) && (
                    <Tooltip label={t('systemPanel.openAnoikis')} placement="right">
                      <a
                        href={`https://anoik.is/systems/${encodeURIComponent(sys.name)}`}
                        target="_blank"
                        rel="noreferrer"
                        className={styles.extLink}
                      >
                        <img src="/vendor/anoikis.png" alt="Anoikis" className={styles.extIcon} loading="lazy" />
                      </a>
                    </Tooltip>
                  )}
                  {sys.eveSystemId && (
                    <Tooltip label={t('systemPanel.openZkb')} placement="right">
                      <a
                        href={`https://zkillboard.com/system/${sys.eveSystemId}/`}
                        target="_blank"
                        rel="noreferrer"
                        className={styles.extLink}
                      >
                        <img src="/vendor/zkillboard-wreck.png" alt="zKillboard" className={styles.extIcon} loading="lazy" />
                      </a>
                    </Tooltip>
                  )}
                </div>
              </InfoSection>
            )}

          </div>
        </div>
        {/* Drags the info column's width — meaningless in column mode, where
            info spans the panel and the panes sit under it. */}
        {!sideBySide && (
          <div
            className="system-panel__col-resize"
            onMouseDown={onColResizeMouseDown}
            title={t('systemPanel.resizeInfo')}
          />
        )}
        </>
        )}

        {/* Deliberately NOT in the system-info header: that block collapses, and a
          control people need in order to find their panels must not be able to
          disappear. This bar sits with the stack it configures. */}
      <div className="panel-stack">
        {/* Deliberately NOT in the system-info header: that block
            collapses, and the control people need in order to find their
            panels must not be able to disappear with it. */}
        <div className="system-panel__stack-bar">
          <button
            type="button"
            className="icon-btn"
            onClick={() => setPanesOpen(true)}
            data-tooltip={t('systemPanel.panesTitle')}
            aria-label={t('systemPanel.panesTitle')}
          >
            <SquaresFourIcon size={14} weight="bold" />
          </button>
        </div>
        {/* One scroller for the whole stack (.panel-stack, above). Giving each
            column its own would re-create the nested-scroller trap documented
            in panels.css: two of them meant the wheel did nothing at all while
            the cursor sat over the wrong block. */}
        <div
          ref={colsRef}
          className={`panel-stack__cols${colCount > 1 ? ' panel-stack__cols--multi' : ''}`}
        >
          {/* An empty column is not rendered at all. Every column takes an equal
              share of the width, so an empty one shows up as a block of dead
              space -- a third of the panel, with three columns and panes in two.
              Nothing is lost by hiding it: panes are moved with the header
              arrows rather than dropped, so an empty column is not a drop target
              and has no reason to occupy space. It reappears the moment a pane
              is moved into it. */}
          {renderedCols.map(({ ids, col }, i) => (
            <Fragment key={col}>
            {i > 0 && (
              /* Divider belongs to the pair either side of it, so it carries
                 both real column indices rather than assuming they adjoin.
                 Double-click resets to an even split -- the only way back once
                 a column has been dragged narrow. */
              <div
                className="panel-stack__divider"
                role="separator"
                aria-orientation="vertical"
                aria-label={t('systemPanel.resizeColumns')}
                data-tooltip={t('systemPanel.resizeColumns')}
                onPointerDown={startColResize(renderedCols[i - 1].col, col)}
                onDoubleClick={() => setStoredWeights(equalWeights(colCount))}
              />
            )}
            <div className="panel-stack__col" style={{ flexGrow: colWeights[col] }}>
              {/* A DndContext per column: a drag stays inside the list it
                  started in, which is what keeps the existing single-list
                  sortable working untouched. Moving BETWEEN columns is the
                  header arrows' job. */}
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd(ids)}>
                <SortableContext items={ids} strategy={verticalListSortingStrategy}>
                  {ids.map((id) => (
                    <DraggableCard
                      key={id}
                      id={id}
                      title={panelTitle[id] ?? id}
                      onUndock={() => undock(id)}
                      onMoveColumn={colCount > 1 ? (dir) => moveColumn(id, dir) : undefined}
                      canMoveLeft={col > 0}
                      canMoveRight={col < colCount - 1}
                      // Signatures and anomalies split a single window-level paste
                      // between them, so both must stay mounted to receive it even
                      // when collapsed. See DraggableCard's keepMounted.
                      keepMounted={id === 'signatures' || id === 'anomalies'}
                    >
                      {cards[id]}
                    </DraggableCard>
                  ))}
                </SortableContext>
              </DndContext>
            </div>
            </Fragment>
          ))}
        </div>
      </div>
      </div>
    </aside>
    )}

    {!floatsOnly && panesOpen && (
      <PanelVisibilityModal
        title={t('systemPanel.panesTitle')}
        hint={t('systemPanel.panesHint')}
        panels={panelOrder.filter(shareVisible).map((id) => ({ id, title: panelTitle[id] ?? id }))}
        isVisible={(id) => !hiddenPanes.has(id)}
        onToggle={togglePane}
        onClose={() => setPanesOpen(false)}
      />
    )}

    {/* Undocked panes — portaled floating windows that follow the selection.
        Pinned ones also stay up when nothing is selected. */}
    {floatingIds.map((id) => (
      <FloatingPanel
        key={id}
        title={pinnedIds.includes(id) ? `${panelTitle[id] ?? id} - ${sysLabel}` : (panelTitle[id] ?? id)}
        geometry={floatingPanels[id]}
        onCommit={(g) => commitGeo(id, g)}
        onRedock={() => redock(id)}
        pinned={pinnedIds.includes(id)}
        onTogglePin={() => togglePin(id)}
        onFocus={() => setTopFloat(id)}
        zIndex={id === topFloat ? 46 : 41}
      >
        {cards[id]}
      </FloatingPanel>
    ))}
    </>
  );
}

// The system's sov hub: its ADM and the current or next vulnerability window.
// Its own component so the 30s clock re-renders just these lines, and the
// cluster-wide hub list is only fetched once a sov system is actually opened.
function SovHubRows({ eveSystemId }: { eveSystemId: number | null }) {
  const { t, i18n } = useTranslation();
  const hub = useSovHub(eveSystemId);
  const now = useNow30s();
  if (!hub) return null;

  // EVE time is UTC. Show the weekday only when the window isn't today.
  const fmt = (d: Date, withDay: boolean) => new Intl.DateTimeFormat(i18n.language, {
    ...(withDay ? { weekday: 'short' as const } : {}),
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC',
  }).format(d);
  const today = new Date(now).toISOString().slice(0, 10);
  const otherDay = (d: Date) => d.toISOString().slice(0, 10) !== today;

  let vuln: string | null = null;
  const { vulnerableStart: start, vulnerableEnd: end } = hub;
  if (start && end && end.getTime() > now) {
    vuln = start.getTime() <= now
      ? t('systemPanel.sovVulnerableNow', { end: fmt(end, otherDay(end)) })
      : t('systemPanel.sovVulnerableNext', {
          start: fmt(start, otherDay(start)),
          end:   fmt(end, false),
          in:    hoursMins(start.getTime() - now),
        });
  }

  return (
    <div className={styles.sovHub}>
      {hub.adm != null && (
        <div className={styles.sovHubItem} data-tooltip={t('systemPanel.sovAdmTip')}>
          <span className={styles.sovLabel}>{t('systemPanel.sovAdm')}</span>
          <span className={styles.sovName}>{hub.adm.toFixed(1)}</span>
        </div>
      )}
      {vuln && (
        <div className={styles.sovHubItem}>
          <span className={styles.sovLabel}>{t('systemPanel.sovVulnerability')}</span>
          <span className={styles.sovName}>{vuln}</span>
        </div>
      )}
    </div>
  );
}

// Tiny refresh button rendered next to the "Sovereignty" header. Calls
// the manual standings refresh endpoint, which re-pulls personal / corp /
// alliance contacts from ESI (bypassing the 6h server TTL) and then
// updates the in-memory cache so every consumer re-renders.
function StandingsRefreshButton({ standings }: { standings: ReturnType<typeof useStandings> }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'idle' | 'ok' | 'err'>('idle');
  const busy = standings.refreshing || status === 'idle' && false; // placeholder, see onClick
  const personalHeld = useScopeHeld('standings');
  const orgHeld      = useScopeHeld('orgStandings');

  async function onClick() {
    // Nothing to refresh from: say which access is missing instead of trying.
    if (!personalHeld && !orgHeld) { promptForScope('standings'); return; }
    const r = await standings.refresh();
    if (!r) { setStatus('err'); }
    else if (r.succeeded?.character || r.succeeded?.corp || r.succeeded?.alliance) {
      toast.success(
        t('systemPanel.standingsRefreshed', {
          personal: r.counts?.character ?? 0,
          corp: r.counts?.corp ?? 0,
          alliance: r.counts?.alliance ?? 0,
        })
      );
      setStatus('ok');
    } else {
      if (!personalHeld)  promptForScope('standings');
      else if (!orgHeld)  promptForScope('orgStandings');
      else                toast.error(t('systemPanel.noContactsRefreshed'));
      setStatus('err');
    }
    setTimeout(() => setStatus('idle'), 2000);
  }

  return (
    <Tooltip label={t('systemPanel.refreshStandings')} placement="above">
      <button
        type="button"
        className={[styles.refreshBtn, standings.refreshing && styles.refreshBtnBusy, status === 'ok' && styles.refreshBtnOk, status === 'err' && styles.refreshBtnErr].filter(Boolean).join(' ')}
        onClick={onClick}
        disabled={standings.refreshing || busy}
      >
        ↻
      </button>
    </Tooltip>
  );
}

// Inline standings strip next to a sov holder row. Renders up to three
// compact pills — Personal / Corp / Alliance — only for buckets that
// actually have a contact for this entity. Colour-coded against in-game
// blue (≥5) / red (≤-5) thresholds with a softer tier inside that range.
function StandingsBadges({
  standings,
  kind,
  id,
}: {
  standings: ReturnType<typeof useStandings>;
  kind: ContactKind;
  id: number;
}) {
  const { t } = useTranslation();
  // Always render the container so the row layout is stable. When the
  // standings call hasn't returned yet, show a single "…" pill instead of
  // disappearing — makes it obvious whether the issue is "no data" vs
  // "data not loaded yet" without opening the network tab.
  if (!standings.loaded) {
    return (
      <div className="sys-info__sov-standings">
        <span
          className="sys-info__sov-standing sys-info__sov-standing--none"
          data-tooltip={t('systemPanel.standingsNotLoaded')}
        >
          <span className="sys-info__sov-standing-value">…</span>
        </span>
      </div>
    );
  }

  const lookup = standings.getStanding(kind, id);
  // Always show all three pills so the layout is consistent across rows.
  // Buckets the user isn't a member of (no corp / no alliance) just show
  // "—" with the "none" colour tier.
  const entries: Array<{ label: string; value: number | null; hasBucket: boolean }> = [
    { label: 'P', value: lookup.character, hasBucket: true },
    { label: 'C', value: lookup.corp,      hasBucket: !!standings.self?.corpId     },
    { label: 'A', value: lookup.alliance,  hasBucket: !!standings.self?.allianceId },
  ];
  return (
    <div className="sys-info__sov-standings">
      {entries.map((e) => {
        const cls = !e.hasBucket || e.value === null ? 'sys-info__sov-standing--none' : standingClass(e.value);
        const lbl = labelFor(t, e.label);
        const tooltip = !e.hasBucket
          ? t('systemPanel.standingNotInBucket', { label: lbl })
          : e.value === null
            ? t('systemPanel.standingNotSet', { label: lbl })
            : t('systemPanel.standingValue', { label: lbl, value: e.value.toFixed(1) });
        return (
          <span
            key={e.label}
            className={`sys-info__sov-standing ${cls}`}
            data-tooltip={tooltip}
          >
            <span className="sys-info__sov-standing-label">{e.label}</span>
            <span className="sys-info__sov-standing-value">
              {!e.hasBucket || e.value === null ? '—' : e.value.toFixed(1)}
            </span>
          </span>
        );
      })}
    </div>
  );
}

function labelFor(t: TFunction, short: string): string {
  switch (short) {
    case 'P': return t('systemPanel.personal');
    case 'C': return t('systemPanel.corp');
    case 'A': return t('systemPanel.alliance');
    default:  return short;
  }
}

// Mirrors EVE's in-game standings flag bands. -5 sits in the "bad" /
// orange band; only values *below* -5 (e.g. -6, -10) flip to the red
// "terrible" band. Same logic on the positive side: +5 is light-blue
// "good"; +10 (or anywhere above +5) is the dark-blue "excellent" tier.
function standingClass(value: number | null): string {
  if (value === null) return 'sys-info__sov-standing--none';
  if (value < -5)     return 'sys-info__sov-standing--hostile';   // -10 zone (red)
  if (value < 0)      return 'sys-info__sov-standing--bad';       // -5 zone (orange)
  if (value > 5)      return 'sys-info__sov-standing--friendly';  // +10 zone (dark blue)
  if (value > 0)      return 'sys-info__sov-standing--good';      // +5 zone (light blue)
  return 'sys-info__sov-standing--neutral';
}
