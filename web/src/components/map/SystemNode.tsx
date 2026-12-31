import type { Side } from './edgeUtils';
import { SeasonDecor } from './SeasonDecor';
import { memo, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Handle, Position, useConnection } from '@xyflow/react';
import {
  HouseIcon, ShieldIcon, CastleTurretIcon, LockIcon, WarningIcon, SkullIcon, LightningIcon,
  SunIcon, SnowflakeIcon, SwordIcon, SparkleIcon, DiamondsFourIcon, SignOutIcon,
  PushPinIcon, BinocularsIcon,
} from '../../icons';
import { usePilotSights } from '../../context/PilotSightContext';
import { timeAgo } from '../../i18n/format';
import type { NodeProps } from '@xyflow/react';
import type { MapSystem } from '../../types';
import { CLASS_COLORS, CLASS_LABELS, EFFECT_ICONS, EFFECT_LABELS, EFFECT_MODIFIERS } from '../../data/wormholes';
import { useMapStore } from '../../store/mapStore';
import { lockedEndSides } from '../../utils/linkLocks';
import { useIntelPulse } from '../../desktop/intel';
import { usePresenceStore } from '../../store/presenceStore';
import { useSystemKill, RECENT_KILL_MS } from '../../store/killStore';
import { useJumpRangeStore } from '../../store/jumpRangeStore';
import { useGateJumpsStore } from '../../store/gateJumpsStore';
import { JUMP_CLASSES } from '../../data/jumpDrives';
import { iskCompact } from '../../utils/isk';
import { useAccountLocations } from '../../hooks/useAccountLocations';
import { useSovData } from '../../hooks/useSovData';
import { useStandings } from '../../hooks/useStandings';
import { useFleet } from '../../hooks/useFleet';
import { useAuth } from '../../context/AuthContext';
import { useUserSetting } from '../../hooks/useUserSetting';
import { useWormholeTypes } from '../../hooks/useWormholeTypes';
import { useRegionBorders } from '../../hooks/useRegionBorders';
import { holeDisplay, whDestClass } from '../../utils/whDest';
import { useIncursions, findIncursion } from '../../hooks/useIncursions';
import { useInsurgency, findInsurgency } from '../../hooks/useInsurgency';
import { useStorms, findStorm } from '../../hooks/useStorms';
import { useScoutConnections, findScoutConnections } from '../../hooks/useScoutConnections';
import { useA0SystemIds } from '../../hooks/useA0Systems';
import { useShatteredSystemIds } from '../../hooks/useShatteredSystems';
import { PREDEFINED_LABELS, parseCustomLabel, labelTextColor } from '../../data/labels';
import { DynamicIcon } from '../DynamicIcon';
import { useIceBeltSystems, hasIceBelt } from '../../hooks/useIceBeltSystems';
import { useCurrentHourKills } from '../../hooks/useCurrentHourKills';
import { useNow30s } from '../../hooks/useNow30s';
import { useStaleThreshold } from '../../hooks/useStaleThreshold';
import { useCustomIntel } from '../../hooks/useCustomIntel';
import { resolveIntelColor, resolveIntelLabel } from '../../utils/intelColors';
import { useWatchlist } from '../../hooks/useWatchlist';
import { matchSystem } from '../../utils/watchMatch';
import { contentFilterActive, systemMatchesContent } from '../../utils/contentMatch';
import { inSpaceView } from '../../utils/spaceView';
import { useSystemOutOfReach } from '../../hooks/useMapReach';
import { useSystemMissingStatics } from '../../hooks/useMissingStatics';
import { scanAge, shortAge } from '../../utils/scanAge';
import { watchMarker } from '../../data/watchMarkers';
import { useHeatmap } from '../../context/HeatmapContext';
import { useShareMode } from '../../context/ShareModeContext';
import { systemDisplayName } from '../../utils/systemName';
import { useSystemAlias } from '../../hooks/useSystemAlias';
import { heatValue, heatColor } from '../../utils/heatmap';
import { WHTypeInfo } from '../ui/WHTypeInfo';
import { truesecColor } from '../../utils/truesec';
import { HOME_SHAPE_KEY, HOME_SHAPE_DEFAULT, normaliseHomeShape } from '../../utils/mapMarkers';

/** The home system's header icon, matching its outline: a shield, a castle
 *  turret, or the house for the other shapes. */
function HomeIcon() {
  const [shape] = useUserSetting<string>(HOME_SHAPE_KEY, HOME_SHAPE_DEFAULT);
  const s = normaliseHomeShape(shape);
  const Icon = s === 'shield' ? ShieldIcon : s === 'fortress' ? CastleTurretIcon : HouseIcon;
  return <Icon size={14} weight="regular" />;
}

type SystemNodeData = MapSystem & { selected: boolean; dimmed?: boolean; routeHighlighted?: boolean };

export const SystemNode = memo(({ data, selected }: NodeProps) => {
  const { t } = useTranslation();
  const sys = data as unknown as SystemNodeData;
  const color = CLASS_COLORS[sys.systemClass];
  // Region is only worth showing for k-space; a wormhole's J-space region code
  // ("B-R00007") carries no useful intel.
  const isKspace = sys.systemClass === 'HS' || sys.systemClass === 'LS' || sys.systemClass === 'NS';
  const selectSystem    = useMapStore((s) => s.selectSystem);
  const compactMode     = useMapStore((s) => s.compactMode);
  const uniformSize     = useMapStore((s) => s.uniformSize);
  // Chain number (utils/chainNumber.ts): only while the map numbers its chain.
  const showStatics     = useMapStore((s) => s.showStatics);
  const uniformWidth    = useMapStore((s) => s.uniformWidth);
  const uniformHeight   = useMapStore((s) => s.uniformHeight);
  const reportNodeSize  = useMapStore((s) => s.reportNodeSize);
  const forgetNodeSize  = useMapStore((s) => s.forgetNodeSize);
  const easyConnect     = useMapStore((s) => s.easyConnect);
  const currentSystemId = useMapStore((s) => s.currentSystemId);
  // Sides holding a locked link end (orange dot), as a string so a node
  // re-renders only when they change.
  const endLockedSides  = useMapStore((s) => lockedEndSides(s.map.connections, sys.id));
  const isCurrent       = sys.id === currentSystemId;
  const sov             = useSovData(sys.eveSystemId);
  const standings       = useStandings();
  const fleet                = useFleet();
  const { user }             = useAuth();
  const [showFleetMembers]   = useUserSetting<boolean>('nexum.fleet.showMembers', true);
  // Fleet members in this exact system, minus the logged-in user — the
  // green you-are-here dot already represents them, so a purple dot
  // alongside would just be noise. When the only member here is the user,
  // this list is empty and the dot is suppressed entirely.
  const fleetHere       = useMemo(() => {
    if (!showFleetMembers)      return undefined;
    if (sys.eveSystemId == null) return undefined;
    const all = fleet.bySystem.get(sys.eveSystemId);
    if (!all || all.length === 0) return undefined;
    const myId = user?.characterId;
    return myId ? all.filter((m) => m.characterId !== myId) : all;
  }, [showFleetMembers, fleet.bySystem, sys.eveSystemId, user?.characterId]);

  // The account's other characters (alts) located in this system — live when
  // online, else their last known position. The character THIS TAB acts as has
  // its own you-are-here dot, so exclude it from the alt list. The session-active
  // character is already excluded server-side; this also drops a PINNED acting
  // character (which the server doesn't know about), so it never shows as both a
  // you-are-here dot and an alt dot.
  const accountLocations     = useAccountLocations();
  const [showAccountChars]   = useUserSetting<boolean>('nexum.account.showOnMap', true);
  const actingUserId = useMapStore((s) => s.routeOrigin?.charId ?? null) ?? user?.id ?? null;
  const accountHere = useMemo(() => {
    if (!showAccountChars || sys.eveSystemId == null) return undefined;
    const here = accountLocations.bySystem.get(sys.eveSystemId)?.filter((c) => c.charId !== actingUserId);
    return here && here.length ? here : undefined;
  }, [showAccountChars, accountLocations.bySystem, sys.eveSystemId, actingUserId]);

  // Other people viewing this map who are currently in this system (presence).
  // Excludes self — the green you-are-here dot covers that. Subscribe to just
  // this system's slice of the presence index (stable ref unless a viewer
  // enters/leaves THIS system), so a viewer moving elsewhere doesn't re-render
  // this node.
  const presenceSlice = usePresenceStore(
    (s) => (sys.eveSystemId == null ? undefined : s.bySystem.get(sys.eveSystemId)),
  );
  const presenceHere    = useMemo(() => {
    if (!presenceSlice || presenceSlice.length === 0) return undefined;
    const myId = user?.characterId;
    const here = presenceSlice.filter((v) => v.characterId !== myId);
    return here.length ? here : undefined;
  }, [presenceSlice, user?.characterId]);

  // Halo around any sov-holder system based on the user's contact bands.
  // Threshold is just "negative or positive" rather than the strict ≤-5
  // EVE flag tier — most players set hostiles to exactly -5 (orange),
  // which we still want to highlight on the map.
  const sovEffective = useMemo(() => {
    if (!standings.loaded || !sov) return 0;
    const values: number[] = [];
    if (sov.corporationId) values.push(standings.getStanding('corporation', sov.corporationId).effective);
    if (sov.allianceId)    values.push(standings.getStanding('alliance',    sov.allianceId).effective);
    if (!values.length) return 0;
    // Pick the most extreme magnitude so a +10 alliance with a 0 corp
    // still flashes blue (and vice-versa for hostile).
    return values.reduce((a, b) => (Math.abs(a) >= Math.abs(b) ? a : b));
  }, [standings, sov]);
  const isSovHostile = sovEffective < 0;
  const isSovBlue    = sovEffective > 0;
  // Each of these scans a cluster-wide array; memoize per-node so the O(n)
  // find/filter only runs when the array or this system's id changes, not on
  // every (re-)render of every node.
  const incursions      = useIncursions();
  const incursion       = useMemo(() => findIncursion(incursions, sys.eveSystemId), [incursions, sys.eveSystemId]);
  const insurgencies    = useInsurgency();
  const insurgency      = useMemo(() => findInsurgency(insurgencies, sys.eveSystemId), [insurgencies, sys.eveSystemId]);
  const storms          = useStorms();
  const storm           = useMemo(() => findStorm(storms, sys.eveSystemId), [storms, sys.eveSystemId]);
  const scoutAll        = useScoutConnections();
  const scoutMatches    = useMemo(() => findScoutConnections(scoutAll, sys.eveSystemId), [scoutAll, sys.eveSystemId]);
  // Shared id-Sets (built once, not per node) for O(1) membership.
  const a0Ids           = useA0SystemIds();
  const isA0            = sys.eveSystemId !== null && a0Ids.has(sys.eveSystemId);
  const shatteredIds    = useShatteredSystemIds();
  const isShattered     = sys.eveSystemId !== null && shatteredIds.has(sys.eveSystemId);
  const iceBeltSystems  = useIceBeltSystems();
  const isIceBelt       = useMemo(() => hasIceBelt(iceBeltSystems, sys.eveSystemId), [iceBeltSystems, sys.eveSystemId]);
  const allKills        = useCurrentHourKills();
  const myKills         = sys.eveSystemId !== null ? allKills.get(sys.eveSystemId) : undefined;
  const hotKills        = !!myKills && myKills.shipKills + myKills.podKills > 0;
  const kills24h        = myKills?.kills24h ?? 0;
  // Live "a kill just happened here" flag from the zKill feed (ephemeral, SSE).
  const recentKill      = useSystemKill(sys.eveSystemId);

  // Active heatmap glow for this node — value for the selected metric,
  // normalised against the per-map max (from HeatmapContext). null = no glow
  // (heatmap off, or this system has no value for the metric).
  const heatmap = useHeatmap();
  const heat = useMemo(() => {
    const metric = heatmap.metric;
    if (metric === 'none' || heatmap.max <= 0) return null;
    const v = heatValue(metric, sys.eveSystemId, allKills, fleet, user?.characterId, heatmap.pilot);
    if (v <= 0) return null;
    // Raw 0..1 share drives the colour (yellow→orange→red); the glow strength
    // is that share times the user intensity, so the busiest system on the map
    // is the reference point and the slider just brightens/dims the rest.
    const raw = Math.min(1, v / heatmap.max);
    return { glow: Math.min(1, raw * heatmap.intensity), color: heatColor(raw, heatmap.colorVision !== 'off') };
  }, [heatmap.metric, heatmap.max, heatmap.intensity, heatmap.colorVision, heatmap.pilot, sys.eveSystemId, allKills, fleet, user?.characterId]);
  const now             = useNow30s();
  // The flag fades once the kill ages past the display window; the 30s ticker
  // re-evaluates this so it drops on its own without another SSE frame.
  const killFresh       = !!recentKill && now - recentKill.flaggedAtMs < RECENT_KILL_MS;
  const [staleHours]    = useStaleThreshold();
  // staleHours === 0 is the "Never fade" sentinel: no system is ever stale.
  const isStale         = staleHours > 0 && !!sys.lastActivityAt &&
                          (now - new Date(sys.lastActivityAt).getTime()) > staleHours * 3_600_000;
  // A primitive, not the whole connection state: that is a new object on
  // every pointer move, which re-rendered every node while a link was drawn.
  const draggingToMe    = useConnection((c) => c.inProgress && c.fromNode?.id !== sys.id);
  const [customIntel]   = useCustomIntel();
  const intelColor      = resolveIntelColor(sys.intel, customIntel);
  const intelLabel      = resolveIntelLabel(sys.intel, customIntel, t);
  // The home marker is the map OWNER's — meaningless (and a touch personal) to a
  // share-link viewer, so hide the home icon + double border in share mode.
  const { isShareMode } = useShareMode();
  const showHome        = sys.isHome && !isShareMode;
  // Personal watchlist: highlight + corner icon when this system matches an
  // entry (by name, class, effect, or a static wormhole type / frig hole).
  const [watchEntries]  = useWatchlist();
  const watchSigTypes   = useMapStore((s) => s.sigTypesBySystem[sys.id]);
  const watchLeadsTo    = useMapStore((s) => s.leadsToClassesBySystem[sys.id]);
  // Memoized: matchSystem scans up to MAX_WATCH (~75) entries; without this it
  // re-ran on every re-render (e.g. every 10s location poll), for every node.
  const watch           = useMemo(
    () => matchSystem(watchEntries, sys, watchSigTypes, watchLeadsTo),
    [watchEntries, sys, watchSigTypes, watchLeadsTo],
  );
  const watchDef        = watch ? watchMarker(watch.marker) : null;
  // Watched pilots (Intel panel) seen in this system in the last 30 days.
  const pilotSights     = usePilotSights(sys.eveSystemId);
  const watchTip        = watch ? (watch.note.trim() || t(`watchMarker.${watch.marker}`)) : undefined;

  // Content filter (map-wide spotlight): when active, systems whose scanned
  // content doesn't match the selected sig/anom types or name fade out; the
  // matching ones stay lit.
  const contentFilter   = useMapStore((s) => s.contentFilter);
  const sysContent      = useMapStore((s) => s.contentBySystem[sys.id]);
  // Scanned-but-not-dived wormholes here — rendered as pills under the node and
  // matched by the content filter's "undived wormhole" state.
  const undivedHoles    = useMapStore((s) => s.undivedWhBySystem[sys.id]);
  const scan            = useMapStore((s) => s.scanBySystem[sys.id]);
  // Scan age view (Content filter): how long since this system was scanned.
  const scanAgeOn       = useMapStore((s) => s.scanAgeView);
  const lastScan        = useMapStore((s) => s.lastScanBySystem[sys.id]);
  const scanNow         = useMapStore((s) => s.collapseNow);
  const ageClass        = scanAgeOn ? scanAge(lastScan, scanNow) : null;
  const [showUndivedWh] = useUserSetting<boolean>('nexum.map.showUndivedWh', true);
  // Region border (opt-in): the other regions this system's stargates lead to,
  // labelled on the node so the exit is visible without mapping the neighbour.
  const [showRegionBorders] = useUserSetting<boolean>('nexum.map.showRegionBorders', false);
  const regionBorders   = useRegionBorders(showRegionBorders && isKspace);
  const borderRegions   = isKspace && sys.eveSystemId != null ? regionBorders[sys.eveSystemId] : undefined;
  // SDE-derived wormhole catalog (the single source of truth for destinations),
  // used to colour statics and undived-hole pills consistently with the rest of
  // the app rather than the drift-prone hardcoded map.
  const whTypes         = useWormholeTypes();
  const filterOn        = contentFilterActive(contentFilter);
  // Statics nobody has found (Content filter, Statics not found).
  const missingJoined   = useSystemMissingStatics(sys.id);
  const missingStatics  = useMemo(() => (missingJoined ? missingJoined.split(',') : undefined), [missingJoined]);
  const contentMatch    = useMemo(
    () => filterOn && systemMatchesContent(sysContent, contentFilter, (undivedHoles?.length ?? 0) > 0, !!missingStatics),
    [filterOn, sysContent, contentFilter, undivedHoles, missingStatics],
  );
  // J-space / K-space view (Content filter section): the other side fades too.
  const spaceView       = useMapStore((s) => s.spaceView);
  // Ship-size view: a system the picked hull can't reach from here fades too.
  const outOfReach      = useSystemOutOfReach(sys.id);
  const filteredOut     = (filterOn && !contentMatch) || !inSpaceView(sys.systemClass, spaceView) || outOfReach;

  // Tooltip label: dedupe by scout system name (Thera / Turnur). Multiple
  // connections from the same scout are summarised, mixed scouts are listed.
  const aliasName = useSystemAlias();
  const scoutLabel = useMemo(() => {
    if (scoutMatches.length === 0) return '';
    const names = Array.from(new Set(scoutMatches.map(c => aliasName(c.outSystemName))));
    return names.length === 1
      ? t('mapNode.scoutConnections', { name: names[0], count: scoutMatches.length })
      : t('mapNode.scoutConnectionsMulti', { names: names.join(' & ') });
  }, [scoutMatches, t, aliasName]);
  // A connection is being drawn to this node — either dragged from a handle, or
  // staged from the context menu and waiting for its target click. Both mean
  // "this node is a candidate", so they share the highlight.
  const connectSourceId = useMapStore((s) => s.connectSourceId);
  const intelPulse      = useIntelPulse(sys.id);
  const isTarget        = draggingToMe
                          || (!!connectSourceId && connectSourceId !== sys.id);
  const isConnectSource = connectSourceId === sys.id;

  // Measure the node so the map store can compute the largest natural
  // width/height across all visible nodes — that becomes the min size
  // applied to everyone when uniform mode is on.
  const nodeRef = useRef<HTMLDivElement | null>(null);
  // Systems with statics (WH chains) can be 6× taller than a K-space
  // node — exclude them from the height max so a single Drifter doesn't
  // force every node on the map to be hundreds of pixels tall. When the
  // user has hidden statics on the map, the WH nodes shrink to the same
  // shape as K-space nodes, so they re-enter the height computation.
  const countHeight = sys.statics.length === 0 || !showStatics;
  useEffect(() => {
    const el = nodeRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      // Use the border-box (= offsetWidth/Height) so minWidth/minHeight
      // applied to *this* element actually engages. contentRect excludes
      // the node's 8–12px padding + 1.5px border, so reporting that
      // value back as the min would always be smaller than the rendered
      // size and the constraint would be a no-op.
      const bb = entry.borderBoxSize?.[0];
      const w = bb ? bb.inlineSize : el.offsetWidth;
      const h = bb ? bb.blockSize  : el.offsetHeight;
      reportNodeSize(sys.id, w, h, countHeight);
    });
    obs.observe(el);
    return () => { obs.disconnect(); forgetNodeSize(sys.id); };
  }, [sys.id, countHeight, reportNodeSize, forgetNodeSize]);

  // Jump-range overlay. When active: the staging system gets a gold ring, systems
  // reachable under the active class filter glow in the tightest-class colour, and
  // everything else dims so the reachable set stands out.
  const jrActive  = useJumpRangeStore((s) => s.stagingId != null);
  const jrInfo    = useJumpRangeStore((s) => (sys.eveSystemId != null ? s.inRange.get(sys.eveSystemId) : undefined));
  const jrStaging = useJumpRangeStore((s) => s.stagingId != null && s.stagingId === sys.eveSystemId);
  const jrFilter  = useJumpRangeStore((s) => s.filterClass);
  // Gate jumps from the route origin (shown on hover for k-space systems).
  const gateJumps    = useGateJumpsStore((s) => (sys.eveSystemId != null ? s.jumps.get(sys.eveSystemId) : undefined));
  const gateOrigin   = useGateJumpsStore((s) => s.originName);
  const isGateOrigin = useGateJumpsStore((s) => s.originId != null && s.originId === sys.eveSystemId);
  let jrGlow: string | null = null;
  let jrDim = false;
  if (jrActive) {
    if (jrStaging) jrGlow = '#ffd54a';
    else if (jrInfo && (!jrFilter || jrInfo.classKeys.includes(jrFilter))) {
      jrGlow = jrFilter ? (JUMP_CLASSES.find((c) => c.key === jrFilter)?.color ?? jrInfo.color) : jrInfo.color;
    } else {
      jrDim = true;   // overlay on but this node isn't reachable (or not under the filter)
    }
  }
  const jrStyle: React.CSSProperties =
    jrStaging ? { boxShadow: `0 0 0 3px ${jrGlow}, 0 0 22px 6px ${jrGlow}`, zIndex: 5 }
    : jrGlow  ? { boxShadow: `0 0 0 2px ${jrGlow}, 0 0 15px 4px ${jrGlow}bb`, zIndex: 4 }
    : jrDim   ? { opacity: 0.25 }
    : {};

  const handleClass = (side: Side) => {
    const locked = sys.lockedSides?.includes(side);
    const endLocked = !locked && endLockedSides.split(',').includes(side);
    return `system-handle${easyConnect ? ' system-handle--ghost' : ''}${locked ? ' system-handle--locked' : ''}${endLocked ? ' system-handle--end-locked' : ''}`;
  };

  return (
    <div
      ref={nodeRef}
      className={`system-node${sys.locked ? ' nopan' : ''}${isTarget ? ' system-node--connect-target' : ''}${isConnectSource ? ' system-node--connect-source' : ''}${isStale ? ' system-node--stale' : ''}${isSovHostile ? ' system-node--sov-hostile' : ''}${isSovBlue ? ' system-node--sov-blue' : ''}${uniformSize ? ' system-node--uniform' : ''}${compactMode ? ' system-node--compact' : ''}${easyConnect ? ' system-node--easy' : ''}${watchDef ? ' system-node--watched' : ''}${filteredOut ? ' system-node--filtered-out' : ''}${contentMatch ? ' system-node--content-match' : ''}${sys.dimmed ? ' system-node--dimmed' : ''}${sys.routeHighlighted ? ' system-node--route' : ''}${sys.systemClass === 'unknown' ? ' system-node--unknown' : ''}${intelPulse ? ` system-node--intel system-node--intel-${intelPulse}` : ''}${ageClass ? ` system-node--age-${ageClass}` : ''}`}
      style={{
        '--class-color': color,
        ...(intelColor ? { '--intel-color': intelColor } : null),
        ...(watchDef ? { '--watch-color': watchDef.color } : null),
        ...(heat ? { '--heat': heat.glow, '--heat-color': heat.color } : null),
        ...(uniformSize && uniformWidth  > 0 ? { minWidth:  uniformWidth  } : null),
        ...(uniformSize && uniformHeight > 0 ? { minHeight: uniformHeight } : null),
        ...jrStyle,
      } as React.CSSProperties}
      data-selected={selected || sys.selected}
      data-heat={heat ? '' : undefined}
      data-status={sys.status}
      data-intel={sys.intel ?? undefined}
      data-home={showHome}
      data-current={isCurrent}
      onClick={(e) => {
        // Skip our single-select on shift-click so ReactFlow's built-in
        // multi-select can add this node to the existing selection. Calling
        // selectSystem here would change selectedSystemId, which fires the
        // systems→nodes effect and wipes ReactFlow's selection state.
        if (e.shiftKey || e.ctrlKey || e.metaKey) return;
        selectSystem(sys.id);
      }}
    >
      {showHome && <span className="system-node__home-shape" aria-hidden><span /></span>}
      {/* Seasonal snow (utils/seasonal.ts); only shown in season (seasonal.css). */}
      <SeasonDecor id={sys.id} />
      {/* Label pills, anchored just above the node's top-left (absolutely
          positioned so they sit outside the node body). Predefined coloured
          pills first, then custom text / icon pills. */}
      {(sys.labels?.length || sys.customLabels?.length || sys.chainLabel) ? (
        <div className="system-node__labels">
          {sys.chainLabel && (
            <span className="system-node__label system-node__label--custom system-node__label--chain">
              {sys.chainLabel}
            </span>
          )}
          {PREDEFINED_LABELS.filter((l) => sys.labels?.includes(l.id)).map((l) => (
            <span key={l.id} className="system-node__label" style={{ background: l.color }}>{l.char}</span>
          ))}
          {(sys.customLabels ?? []).map((raw, i) => {
            const parsed = parseCustomLabel(raw);
            if (!parsed) return null;
            return (
              <span
                key={i}
                className={`system-node__label${parsed.color ? '' : ' system-node__label--custom'}`}
                style={parsed.color ? { background: parsed.color, color: labelTextColor(parsed.color), textShadow: 'none' } : undefined}
              >
                {parsed.kind === 'icon'
                  ? <DynamicIcon name={parsed.value} size={12} weight="fill" />
                  : parsed.value}
              </span>
            );
          })}
        </div>
      ) : null}

      {/* Scan progress, bottom-right. Absolutely positioned so it takes no
          layout space and cannot be squeezed: the meta row fills up with kill,
          effect and sovereignty icons, and anything sharing that row loses.
          The bottom-LEFT corner is left alone for the undived-wormhole capsules.

          Hidden when a system has no signatures — "0%" on every unvisited system
          would be noise. Amber below 100%, so a new unscanned signature landing
          in a system you had finished changes the node on its own. */}
      {ageClass && (
        <span
          className={`system-node__scan system-node__scan-age system-node__scan-age--${ageClass}`}
          title={lastScan != null ? t('mapNode.lastScanned', { when: new Date(lastScan).toLocaleString() }) : t('mapNode.neverScanned')}
        >
          {lastScan != null ? shortAge(lastScan, scanNow) : '–'}
          {scan && scan.total > 0 ? ` · ${Math.round((scan.scanned / scan.total) * 100)}%` : ''}
        </span>
      )}
      {!ageClass && scan && scan.total > 0 && (
        <span
          className={`system-node__scan${scan.scanned < scan.total ? ' system-node__scan--partial' : ''}`}
          title={t('mapNode.scanned', { scanned: scan.scanned, total: scan.total })}
        >
          {Math.round((scan.scanned / scan.total) * 100)}%
        </span>
      )}

      {/* Gate jumps from the route origin — appears on hover for k-space systems. */}
      {gateJumps != null && !isGateOrigin && (
        <span
          className="system-node__gate-jumps"
          title={gateOrigin
            ? t('mapNode.jumpsFrom', { count: gateJumps, origin: gateOrigin })
            : t('mapNode.jumps', { count: gateJumps })}
        >
          {/* The word, not a bare number: "38" alone on a node was routinely
              read as anything but a jump count. i18next picks the singular so
              an adjacent system reads "1 jump", not "1 jumps". */}
          {t('mapNode.jumps', { count: gateJumps })}
        </span>
      )}

      {/* Always present so existing edge handle references stay valid across mode toggles */}
      {/* Coloured when links are locked to that side: orange = some, red = all
          (utils/linkLocks.ts). */}
      <Handle type="source" position={Position.Top}    id="top"    className={handleClass('top')} />
      <Handle type="source" position={Position.Right}  id="right"  className={handleClass('right')} />
      <Handle type="source" position={Position.Bottom} id="bottom" className={handleClass('bottom')} />
      <Handle type="source" position={Position.Left}   id="left"   className={handleClass('left')} />

      {/* Top-right intel marker. Real element (not a ::after) so it can carry
          a tooltip showing the intel label on hover. */}
      {sys.intel && (
        <span
          className="system-node__intel-corner"
          data-tooltip={intelLabel ?? undefined}
          aria-label={intelLabel ?? undefined}
        />
      )}

      {/* Top-left watchlist marker — the glyph for the marker kind, with the
          entry's note (or marker name) as the tooltip. */}
      {watchDef && (
        <span
          className="system-node__watch-corner"
          data-tooltip={watchTip}
          aria-label={watchTip}
        >
          <watchDef.Icon size={11} weight="fill" />
        </span>
      )}

      {/* Bottom-left: watched pilots seen here, bright when one was seen in
          the last day. The tooltip names them and when. */}
      {pilotSights && pilotSights.length > 0 && (() => {
        const tip = t('pilots.seenHere', {
          list: pilotSights.map((p) => `${p.name} (${timeAgo(t, p.at)})`).join(', '),
        });
        return (
          <span
            className="system-node__pilot-corner"
            data-recent={now - pilotSights[0].at < 86_400_000 ? '' : undefined}
            data-tooltip={tip}
            aria-label={tip}
          >
            <BinocularsIcon size={10} weight="fill" />
            {pilotSights.length > 1 && <span className="system-node__pilot-count">{pilotSights.length}</span>}
          </span>
        );
      })()}

      {easyConnect && (
        <>
          {/* Full-node source handle — drag from anywhere on the node to start a connection */}
          <Handle type="source" position={Position.Right} id="easy-source" className="system-node__easy-handle" />
          {/* Full-node target handle — isConnectableStart=false so it only receives, not starts */}
          <Handle type="target" position={Position.Left}  id="easy-target" className="system-node__easy-handle" isConnectableStart={false} />
          {/* Separate drag grip so nodes can still be moved */}
          <div className="system-node__drag-handle drag-handle" />
        </>
      )}

      <div className="system-node__header">
        {isCurrent && <span className="system-node__current-dot" />}
        {fleetHere && fleetHere.length > 0 && (
          <span className="system-node__fleet-dot-wrap">
            <span className="system-node__fleet-count">{fleetHere.length}</span>
            <span className="system-node__fleet-tooltip">
              {fleetHere.map((m) => (
                <span key={m.characterId} className="system-node__fleet-tooltip-row">
                  {m.characterName ?? t('mapNode.characterFallback', { id: m.characterId })}
                </span>
              ))}
            </span>
          </span>
        )}
        {accountHere && (
          <span className="system-node__alt-dot-wrap">
            <span className="system-node__alt-count">{accountHere.length}</span>
            <span className="system-node__alt-tooltip">
              {accountHere.map((c) => (
                <span key={c.charId} className="system-node__alt-tooltip-row">
                  {c.characterName}
                  {!c.online && <span className="system-node__alt-offline">{t('mapNode.altLastKnown')}</span>}
                </span>
              ))}
            </span>
          </span>
        )}
        {presenceHere && (
          <span className="system-node__presence-dot-wrap">
            <span className="system-node__presence-dot" />
            <span className="system-node__presence-tooltip">
              {presenceHere.map((v) => (
                <span key={v.characterId} className="system-node__presence-tooltip-row">
                  {v.characterName || t('mapNode.characterFallback', { id: v.characterId })}
                </span>
              ))}
            </span>
          </span>
        )}
        {showHome && (
          <span className="system-node__home-icon" aria-label={t('mapNode.homeSystem')}>
            <HomeIcon />
          </span>
        )}
        {sys.tag && <span className="system-node__tag">{sys.tag}</span>}
        <span className="system-node__name">{systemDisplayName(sys) || t('mapNode.unknown')}</span>
        {/* K-space only. Every J-space system is -1.0, so printing it on a
            wormhole node is a constant dressed up as data — it takes header
            space and reads as though it distinguishes one hole from another.
            The class badge below already says C1..C6 / Thera / Drifter, which
            is the number that actually varies. */}
        {isKspace && sys.security != null && Number.isFinite(Number(sys.security)) && (
          <span className="system-node__truesec" style={{ color: truesecColor(Number(sys.security)) }}>
            {Number(sys.security).toFixed(1)}
          </span>
        )}
        {sov?.logoUrl && (
          <div className="system-node__sov-logo-wrap">
            <img className="system-node__sov-logo" src={sov.logoUrl} alt={sov.controller} />
            <span className="system-node__sov-tooltip">
              {sov.controller}
              {sov.ticker && <span className="system-node__sov-tooltip__ticker">[{sov.ticker}]</span>}
            </span>
          </div>
        )}
      </div>

      <div className="system-node__meta-row">
        <span className="system-node__class-badge">{CLASS_LABELS[sys.systemClass]}</span>
        <div className="system-node__icons">
          {killFresh && recentKill && (
            <span className="system-node__recentkill-icon">
              <SkullIcon size={14} weight="fill" />
              <span className="system-node__recentkill-tooltip">
                {t('mapNode.recentKill', {
                  value: iskCompact(recentKill.totalValue),
                  ago: Math.max(0, Math.round((now - recentKill.atMs) / 60_000)),
                })}
              </span>
            </span>
          )}
          {(hotKills || kills24h > 0) && myKills && (
            // Sword + the last 24 hours' count; bright while there's been
            // fighting this hour, dimmed when it's only earlier in the day.
            <span className={`system-node__kill-icon${hotKills ? '' : ' system-node__kill-icon--quiet'}`}>
              <SwordIcon size={14} weight="regular" />
              {kills24h > 0 && <span className="system-node__kill-count">{kills24h}</span>}
              <span className="system-node__kill-tooltip">
                <span className="system-node__kill-tooltip-main">
                  {t('mapNode.kills24h', { count: kills24h })}
                </span>
                {hotKills && (
                  <span className="system-node__kill-tooltip-main">
                    {t('mapNode.killsTooltip', {
                      ships: t('mapNode.killShips', { count: myKills.shipKills }),
                      pods:  t('mapNode.killPods',  { count: myKills.podKills }),
                    })}
                  </span>
                )}
                <span className="system-node__kill-tooltip-hint">
                  {t('mapNode.killsTooltipHint')}
                </span>
              </span>
            </span>
          )}
          {isA0 && (
            <span className="system-node__a0-icon">
              <SunIcon size={14} weight="regular" />
              <span className="system-node__a0-tooltip">{t('mapNode.a0Sun')}</span>
            </span>
          )}
          {isShattered && (
            <span className="system-node__shattered-icon">
              <DiamondsFourIcon size={14} weight="regular" />
              <span className="system-node__shattered-tooltip">{t('mapNode.shattered')}</span>
            </span>
          )}
          {isIceBelt && (
            <span className="system-node__ice-icon">
              <SnowflakeIcon size={14} weight="regular" />
              <span className="system-node__ice-tooltip">{t('mapNode.iceBelt')}</span>
            </span>
          )}
          {incursion && (
            <span className="system-node__incursion-icon">
              <WarningIcon size={14} weight="regular" />
              <span className="system-node__incursion-tooltip">{t('mapNode.incursion')}</span>
            </span>
          )}
          {storm && (
            <span className={`system-node__storm-icon system-node__storm-icon--${storm.stormType}`}>
              <LightningIcon size={14} weight="regular" />
              <span className="system-node__storm-tooltip">
                <span className="system-node__storm-tooltip__title">{t('mapNode.stormTitle', { name: storm.stormName })}</span>
                <span>{t('mapNode.stormLastReport', { value: storm.lastReport })}</span>
                {storm.reportedBy && <span>{t('mapNode.stormReportedBy', { value: storm.reportedBy })}</span>}
              </span>
            </span>
          )}
          {sys.locked && (
            <span className="system-node__lock-icon">
              <LockIcon size={14} weight="regular" />
            </span>
          )}
          {sys.keep && !sys.locked && (
            <span className="system-node__lock-icon" data-tooltip={t('mapNode.kept')}>
              <PushPinIcon size={14} weight="fill" />
            </span>
          )}
          {insurgency && (
            <span className="system-node__insurgency-icon">
              <SkullIcon size={14} weight="regular" />
              <span className="system-node__insurgency-tooltip">{t('mapNode.insurgency')}</span>
            </span>
          )}
          {scoutMatches.length > 0 && (
            <span className="system-node__scout-icon">
              <SparkleIcon size={14} weight="regular" />
              <span className="system-node__scout-tooltip">{scoutLabel}</span>
            </span>
          )}
          {sys.effect !== 'none' && (
            <span
              className="system-node__effect-icon"
              style={{ color: EFFECT_ICONS[sys.effect].color }}
            >
              {EFFECT_ICONS[sys.effect].symbol}
              <span className="system-node__effect-tooltip">
                <span className="system-node__effect-tooltip__title">{EFFECT_LABELS[sys.effect]}</span>
                {EFFECT_MODIFIERS[sys.effect].map(({ label, good }) => (
                  <span key={label} className={good ? 'system-node__effect-tooltip__good' : 'system-node__effect-tooltip__bad'}>
                    {good ? '▲' : '▼'} {label}
                  </span>
                ))}
              </span>
            </span>
          )}
        </div>
      </div>

      {!compactMode && isKspace && sys.regionName && (
        <div className="system-node__npc-type">
          {sys.regionName}{sys.npcType ? ` - ${sys.npcType}` : ''}
        </div>
      )}

      {borderRegions && borderRegions.length > 0 && (
        <div
          className="system-node__region-border"
          title={t('mapNode.regionBorderTitle', { regions: borderRegions.join(', ') })}
        >
          <SignOutIcon size={12} weight="bold" />
          <span className="system-node__region-border-names">{borderRegions.join(' · ')}</span>
        </div>
      )}

      {!compactMode && showStatics && sys.statics.length > 0 && (
        <div className="system-node__statics">
          <div className="title">{t('mapNode.statics')}</div>
          {sys.statics.map((s) => {
            const dest = whDestClass(s, whTypes);
            return (
              <WHTypeInfo key={s} code={s}>
              <span className={`system-node__static-tag${contentFilter.missingStatics && missingStatics?.includes(s) ? ' system-node__static-tag--missing' : ''}`}>
                {s}
                {dest && (
                  <span
                    className="system-node__static-dest"
                    style={{ color: CLASS_COLORS[dest] }}
                  >
                    {dest}
                  </span>
                )}
              </span>
              </WHTypeInfo>
            );
          })}
        </div>
      )}

      {/* Statics in compact mode. The block above is hidden there, which loses
          the one thing a wormholer routes by, so the destination classes alone
          sit along the bottom — what Pathfinder and Wanderer show — in a single
          short row rather than a titled list. Hover still gives full detail
          through WHTypeInfo, and the code is shown when the destination can't
          be resolved so nothing silently disappears. */}
      {compactMode && showStatics && sys.statics.length > 0 && (
        <div className="system-node__statics-compact">
          <span className="system-node__statics-compact-label">{t('mapNode.statics')}</span>
          {sys.statics.map((s) => {
            const dest = whDestClass(s, whTypes);
            return (
              <WHTypeInfo key={s} code={s}>
                <span
                  className={`system-node__static-mini${contentFilter.missingStatics && missingStatics?.includes(s) ? ' system-node__static-tag--missing' : ''}`}
                  style={dest ? { color: CLASS_COLORS[dest] } : undefined}
                >
                  {dest ?? s}
                </span>
              </WHTypeInfo>
            );
          })}
        </div>
      )}

      {showUndivedWh && undivedHoles && undivedHoles.length > 0 && (
        <div className="system-node__holes">
          {undivedHoles.map((h) => {
            // Destination + colour from the single SDE-backed source (type first,
            // else the leads-to band) so pills match the signature pane.
            const disp = holeDisplay(h.code, h.leadsTo, whTypes);
            return (
              <span
                key={h.id}
                className="system-node__hole"
                style={disp ? { background: disp.color } : undefined}
                title={`${t('mapNode.undivedWhTitle')} — ${h.sigId || '?'} · ${h.code || t('mapNode.undivedUnknown')}${disp ? ` → ${disp.label}` : ''}`}
                onClick={(e) => { e.stopPropagation(); selectSystem(sys.id); }}
              />
            );
          })}
        </div>
      )}

      {!compactMode && incursion && (
        <div className="system-node__incursion-badge">
          {incursion.factionLogoUrl && (
            <img className="system-node__incursion-logo" src={incursion.factionLogoUrl} alt={incursion.factionName} />
          )}
          <span className="system-node__incursion-label">
            {incursion.isStaging ? t('mapNode.staging') : t('mapNode.incursionBadge')}
            <span className="system-node__incursion-badge-tooltip">{incursion.factionName}</span>
          </span>
        </div>
      )}

      {!compactMode && insurgency && (
        <div className="system-node__insurgency-badge">
          {insurgency.factionLogoUrl && (
            <img className="system-node__insurgency-logo" src={insurgency.factionLogoUrl} alt={insurgency.factionName} />
          )}
          <span className="system-node__insurgency-label">
            {insurgency.corruptionState > 0 ? t('mapNode.corrupted') : t('mapNode.suppressed')}
            <span className="system-node__insurgency-badge-tooltip">{insurgency.factionName}</span>
          </span>
        </div>
      )}

    </div>
  );
});

SystemNode.displayName = 'SystemNode';
