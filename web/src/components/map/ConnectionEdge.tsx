import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  getBezierPath, getStraightPath, getSmoothStepPath,
  EdgeLabelRenderer, BaseEdge, useStore,
} from '@xyflow/react';
import type { EdgeProps } from '@xyflow/react';
import type { MapConnection } from '../../types';
import { useMapStore } from '../../store/mapStore';
import { useNow30s } from '../../hooks/useNow30s';
import { useWatchlist } from '../../hooks/useWatchlist';
import { useWormholeTypes } from '../../hooks/useWormholeTypes';
import { matchConnection } from '../../utils/watchMatch';
import { useJumpDistance, useJdcLevel } from '../../hooks/useJumpRange';
import { classesInRange } from '../../data/jumpDrives';
import { watchMarker } from '../../data/watchMarkers';
import { effectiveExpiryMs, lifeBucket, type TimeBucket } from '../../utils/whLifetime';
import { DynamicIcon } from '../DynamicIcon';
import { hoursMins } from '../../i18n/format';
import { shortSigId, CONN_INFO_KEY, type ConnInfoMode, type LinkEndSigs } from '../../utils/linkSigIds';
import { useUserSetting } from '../../hooks/useUserSetting';
import { InfoIcon } from '../../icons';
import type { TFunction } from 'i18next';
import { useLinkRoute, routeFits, routePath, reportLabelSize, reportDrawnLink, useDrawnLabel } from '../../utils/linkRouting';

// CSS custom properties (resolved via the edge path's inline `style`) so the
// colour-vision palettes (--cv-conn-* in styles/tokens.css) re-map connection colours.
const STANDARD_COLOR = 'var(--cv-conn-standard)';
const JUMPGATE_COLOR  = 'var(--cv-conn-jumpgate)';
const GATE_COLOR      = 'var(--cv-conn-gate)';
const CYNO_COLOR      = 'var(--cv-conn-cyno)';   // cyno-jump route (purple, palette-aware)
const HIGHLIGHT_COLOR = 'var(--cv-conn-highlight)';

// Perpendicular spacing between multiple connections that share the same pair
// of systems, so they fan apart instead of stacking on one line.
const PARALLEL_SEP = 18;

const TIME_COLORS: Record<string, string> = {
  lessThan4h: 'var(--cv-conn-4h)',
  lessThan1h: 'var(--cv-conn-1h)',
  expired:    'var(--cv-conn-expired)',
};

// Ship-size limit, shown beside the wormhole type. The code already implies it
// to anyone who has the table memorised; this is for everyone else, and for the
// untyped / bare-K162 holes where the size is whatever a scout set by hand.
const SIZE_LABELS: Record<string, string> = {
  xl: 'XL', large: 'L', medium: 'M', small: 'S',
};

const MASS_LABELS: Record<string, { text: string; cls: string }> = {
  stable:       { text: '> 50%', cls: 'connection-label__mass' },
  moreThan50:   { text: '> 50%', cls: 'connection-label__mass' },
  destabilized: { text: '< 50%', cls: 'connection-label__mass connection-label__mass--warn' },
  critical:     { text: '< 10%', cls: 'connection-label__mass connection-label__mass--crit' },
};

/**
 * Colour + label for a live time bucket. The two sub-4h buckets show a live
 * countdown (updated by useNow30s); "< 1 day" is a static band label; a fresh
 * hole (> 24h left) carries no time label. Returns null text ⇒ no label drawn.
 */
function bucketDisplay(
  bucket: TimeBucket, remainingMs: number, t: TFunction,
): { color: string; text: string | null; cls: string } {
  switch (bucket) {
    case 'expired':     return { color: TIME_COLORS.expired,    text: '!',                     cls: 'connection-label__crit' };
    case 'lessThan1h':  return { color: TIME_COLORS.lessThan1h, text: hoursMins(remainingMs),  cls: 'connection-label__eol' };
    case 'lessThan4h':  return { color: TIME_COLORS.lessThan4h, text: hoursMins(remainingMs),  cls: 'connection-label__eol' };
    case 'lessThan24h': return { color: STANDARD_COLOR,         text: t('mapEdge.lessThan24h'), cls: 'connection-label__eol' };
    default:            return { color: STANDARD_COLOR,         text: null,                    cls: '' };
  }
}

export const ConnectionEdge = memo(({
  id, source, target, sourceX, sourceY, targetX, targetY,
  sourcePosition, targetPosition, data, selected,
}: EdgeProps) => {
  const { t } = useTranslation();
  const conn = data as unknown as MapConnection & {
    edgeStyle?: string;
    connectionThickness?: 'thin' | 'standard' | 'thick' | 'extra';
    highlighted?: boolean;
    dimmed?: boolean;
    /** Both ends faded by the J-space / K-space view. */
    spaceOut?: boolean;
    parallelIndex?: number;
    parallelCount?: number;
    endSigs?: LinkEndSigs | null;
  };
  const selectConnection = useMapStore((s) => s.selectConnection);
  const whTypes = useWormholeTypes();
  // Folded links show a marker until clicked open; click again to fold.
  const [infoMode] = useUserSetting<ConnInfoMode>(CONN_INFO_KEY, 'full');
  const [open, setOpen] = useState(false);
  const folded = infoMode === 'folded' && !open;
  const now = useNow30s();

  // Lit because the hovered/selected system is one of its endpoints — these get
  // recoloured (not just glowed) so a system's links pop out of a tangle.
  const highlighted = !!conn?.highlighted;
  // Emphasised = clicked-selected OR highlighted: drives stroke width / glow.
  const emphasized = selected || highlighted;

  // Watchlist: a connection whose wormhole type (or frig-hole size) is on the
  // user's watchlist gets a coloured glow in the marker colour.
  const [watchEntries] = useWatchlist();
  const watch = conn ? matchConnection(watchEntries, conn) : null;
  const watchColor = watch ? watchMarker(watch.marker).color : null;

  // Cyno-jump auto-annotation: for a cyno-tagged edge, resolve its endpoints' EVE
  // ids (null otherwise, so non-cyno edges never re-run the find or fetch), get
  // the star-to-star light-year distance, and classify by the user's JDC.
  const cynoEdge = conn?.connectionType === 'cyno';
  const srcEve = useMapStore((s) => (cynoEdge ? (s.map.systems.find((x) => x.id === conn.sourceId)?.eveSystemId ?? null) : null));
  const tgtEve = useMapStore((s) => (cynoEdge ? (s.map.systems.find((x) => x.id === conn.targetId)?.eveSystemId ?? null) : null));
  // High-sec endpoint → only JF / Black Ops are relevant (caps don't operate there).
  const cynoHighsec = useMapStore((s) => cynoEdge && (
    s.map.systems.find((x) => x.id === conn.sourceId)?.systemClass === 'HS' ||
    s.map.systems.find((x) => x.id === conn.targetId)?.systemClass === 'HS'
  ));
  const cynoLy = useJumpDistance(srcEve, tgtEve, cynoEdge);
  const [jdc] = useJdcLevel();

  let [edgePath, labelX, labelY] = (() => {
    const args = { sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition };
    switch (conn?.edgeStyle) {
      case 'straight':     return getStraightPath({ sourceX, sourceY, targetX, targetY });
      case 'smoothstep':   return getSmoothStepPath(args);
      default:             return getBezierPath(args);
    }
  })();

  // Multiple connections between the same two systems would otherwise draw on
  // top of each other. Bow each one perpendicular to the straight source->
  // target line by an index-based offset, symmetric around the centre, so they
  // fan apart. Style-agnostic: a single edge (the common case) is untouched.
  // Routed around the systems in its way ("Route links around systems"), when
  // the route still matches where the link's ends are. libavoid already keeps
  // parallel links apart, so the bow below is skipped for a routed one.
  const route = useLinkRoute(id);
  // Its ends are the router's own: links sharing a side are nudged apart
  // there, a few pixels either side of the handle.
  const routed = route && routeFits(route, sourceX, sourceY, targetX, targetY) ? route : null;
  if (routed) [edgePath, labelX, labelY] = [routePath(routed.pts), routed.label.x, routed.label.y];

  const parallelCount = conn?.parallelCount ?? 1;
  if (parallelCount > 1 && !routed) {
    const idx    = conn?.parallelIndex ?? 0;
    const spread = (idx - (parallelCount - 1) / 2) * PARALLEL_SEP;
    if (spread !== 0) {
      const dx  = targetX - sourceX;
      const dy  = targetY - sourceY;
      const len = Math.hypot(dx, dy) || 1;
      const nx  = -dy / len; // perpendicular unit vector
      const ny  =  dx / len;
      const cx  = (sourceX + targetX) / 2 + nx * spread;
      const cy  = (sourceY + targetY) / 2 + ny * spread;
      edgePath = `M ${sourceX},${sourceY} Q ${cx},${cy} ${targetX},${targetY}`;
      // Quadratic-bezier midpoint (t=0.5) for the label.
      labelX = 0.25 * sourceX + 0.5 * cx + 0.25 * targetX;
      labelY = 0.25 * sourceY + 0.5 * cy + 0.25 * targetY;
    }
  }

  // Its label's real size, so labels can be kept off each other. Not
  // while it's lit, picked or unfolded: that can grow it, and the rest of the
  // map's labels shouldn't move because of a hover.
  const labelRef = useRef<HTMLDivElement>(null);
  const measure = !highlighted && !selected && !open;
  useLayoutEffect(() => {
    const el = labelRef.current;
    if (measure && el) reportLabelSize(id, el.offsetWidth, el.offsetHeight);
  });

  // Drawn the normal way: the label slides along the line when the middle is
  // taken by another label or a system.
  const isRouted = !!routed, midX = labelX, midY = labelY;
  useLayoutEffect(() => {
    reportDrawnLink(id, isRouted ? null : { path: edgePath, x: midX, y: midY });
  }, [id, isRouted, edgePath, midX, midY]);
  useEffect(() => () => reportDrawnLink(id, null), [id]);
  const spot = useDrawnLabel(id, edgePath);
  if (spot) [labelX, labelY] = [spot.x, spot.y];

  const isJumpgate = conn?.connectionType === 'jumpgate'; // player Ansiblex bridge
  const isGate     = conn?.connectionType === 'gate';     // in-game stargate
  const isCyno     = conn?.connectionType === 'cyno';     // tagged cyno-jump route
  // Stargates, Ansiblex bridges and cyno routes are infrastructure/intel, not
  // wormholes — no lifetime or mass to track.
  const noLifetime = isJumpgate || isGate || isCyno;
  // Quarantined: the backing wormhole sig was deleted (hole collapsed). Kept on
  // the map but rendered severed (dashed/red + a ✂ marker) so the chain is
  // still traceable but clearly no longer an active link.
  const broken = !!conn?.broken;

  // Live lifetime: derive the current bucket from the hole's effective expiry
  // (manual override, legacy EOL mark, or createdAt + the wh type's max life),
  // re-evaluated every 30s via `now` so a hole visibly ages on its own. Null =
  // lifetime unknown (untyped / bare K162) → fall back to the stored category.
  const expiryMs   = !noLifetime && conn ? effectiveExpiryMs(conn, whTypes) : null;
  const lifeState  = expiryMs != null ? bucketDisplay(lifeBucket(expiryMs - now), expiryMs - now, t) : null;
  const timeStatus = conn?.timeStatus ?? null;

  const color = isCyno ? CYNO_COLOR
    : isJumpgate ? JUMPGATE_COLOR
    : isGate ? GATE_COLOR
    : (lifeState?.color ?? TIME_COLORS[timeStatus ?? ''] ?? STANDARD_COLOR);
  // Final stroke: broken keeps severed-red; otherwise a highlighted link (its
  // system is hovered/selected) takes the highlight hue, else its own state colour.
  const strokeColor = broken
    ? 'var(--cv-conn-expired)'
    : highlighted ? HIGHLIGHT_COLOR : color;
  // Per-user thickness preference. Standard = the historical 4 / 6 pair;
  // other steps scale around that. Selected always renders 2px thicker
  // than unselected so the selection highlight stays visible at every
  // size. See MapSidebar's Connection Thickness dropdown.
  const baseWidth = (
    conn?.connectionThickness === 'thin'  ? 2 :
    conn?.connectionThickness === 'thick' ? 6 :
    conn?.connectionThickness === 'extra' ? 8 :
    4
  );
  const strokeWidth = emphasized ? baseWidth + 2 : baseWidth;
  const massLabel   = !noLifetime && conn?.massStatus ? (MASS_LABELS[conn.massStatus] ?? null) : null;

  // A frigate-sized hole gets its own dash. Dashing already marks Ansiblex and
  // cyno routes, but neither can also be a wormhole, so the channel is free
  // here. A broken hole keeps its severed dash — being dead outranks being
  // small.
  const frigHole = !noLifetime && !broken && conn?.size === 'small';
  // Only wormholes have a size worth stating; a gate or an Ansiblex takes
  // anything. Small and medium are flagged as restrictions because they change
  // what you can bring — medium especially, since nothing on the LINE marks it.
  const sizeText = !noLifetime && conn?.size ? (SIZE_LABELS[conn.size] ?? null) : null;
  const sizeRestrictive = conn?.size === 'small' || conn?.size === 'medium';
  const dash = broken ? '5 7' : isCyno ? '2 6' : isJumpgate ? '10 5' : frigHole ? '4 4' : undefined;

  // Mass rides a SECOND channel rather than competing for colour, which
  // lifetime already owns. A thin core in the mass colour runs inside the
  // line, so a hole that is both EOL and critical reads as both at once
  // instead of one state overwriting the other. Same tokens as the mass
  // label, so the line and the text agree.
  const massCore = !noLifetime && !broken
    ? conn?.massStatus === 'critical'     ? 'var(--cv-conn-expired)'
    : conn?.massStatus === 'destabilized' ? 'var(--cv-conn-1h)'
    : null
    : null;

  // The sig to warp to at each end: the top/left system's above the label,
  // the other's below. Short links leave no room either side, so a
  // side-by-side link adds a chevron pointing the way each sig leads: the
  // left system's sig points right, across the link, and vice versa.
  const endSigs = !noLifetime && !broken ? conn?.endSigs ?? null : null;
  // Judged from the systems' centres, not the handle ends: two systems
  // dragged close or overlapping cross their handles, which would swap the
  // sigs' places and chevrons while the systems still sit side by side.
  const layout = useStore((s) => {
    const a = s.nodeLookup.get(source);
    const b = s.nodeLookup.get(target);
    if (!a || !b) return null;
    const dx = (b.internals.positionAbsolute.x + (b.measured.width ?? 0) / 2)
             - (a.internals.positionAbsolute.x + (a.measured.width ?? 0) / 2);
    const dy = (b.internals.positionAbsolute.y + (b.measured.height ?? 0) / 2)
             - (a.internals.positionAbsolute.y + (a.measured.height ?? 0) / 2);
    const side = Math.abs(dx) >= Math.abs(dy);
    return side ? (dx >= 0 ? 'side' : 'side-rev') : (dy >= 0 ? 'stack' : 'stack-rev');
  });
  const sideBySide = layout
    ? layout.startsWith('side')
    : Math.abs(targetX - sourceX) >= Math.abs(targetY - sourceY);
  const sourceFirst = layout
    ? !layout.endsWith('-rev')
    : sideBySide ? sourceX <= targetX : sourceY <= targetY;
  const sigTag = (sigId: string | null, chevron: 'before' | 'after') => sigId
    ? (
      <span className="connection-sig" title={sigId}>
        {sideBySide && chevron === 'before' && <span className="connection-sig__dir">{'\u2039'}</span>}
        {shortSigId(sigId)}
        {sideBySide && chevron === 'after' && <span className="connection-sig__dir">{'\u203a'}</span>}
      </span>
    )
    : null;
  const [firstId, lastId] = endSigs
    ? sourceFirst ? [endSigs.source, endSigs.target] : [endSigs.target, endSigs.source]
    : [null, null];
  const firstSig = sigTag(firstId, 'after');
  const lastSig = sigTag(lastId, 'before');

  // Prefer the live bucket label; fall back to the stored category label only
  // for a connection whose lifetime is unknown but which carries a legacy
  // timeStatus value (e.g. a hand-set band on an untyped hole).
  const timeLabel = (() => {
    if (lifeState) return lifeState.text ? { text: lifeState.text, cls: lifeState.cls } : null;
    switch (timeStatus) {
      case 'lessThan24h': return { text: t('mapEdge.lessThan24h'), cls: 'connection-label__eol' };
      case 'lessThan4h':  return { text: t('mapEdge.lessThan4h'),  cls: 'connection-label__eol' };
      case 'lessThan1h':  return { text: t('mapEdge.lessThan1h'),  cls: 'connection-label__eol' };
      case 'expired':     return { text: '!',        cls: 'connection-label__crit' };
      default:            return null;
    }
  })();

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          // A hovered/selected system's links recolour to the highlight hue so
          // they stand out; broken links keep the severed-red so their state
          // stays readable even while highlighted.
          stroke: strokeColor,
          strokeWidth: watchColor ? strokeWidth + 1 : strokeWidth,
          strokeDasharray: dash,
          filter: [
            emphasized ? `drop-shadow(0 0 6px ${strokeColor})` : null,
            watchColor ? `drop-shadow(0 0 5px ${watchColor}) drop-shadow(0 0 2px ${watchColor})` : null,
          ].filter(Boolean).join(' ') || undefined,
          opacity: conn?.dimmed ? 0.1 : conn?.spaceOut && !emphasized ? 0.3 : broken ? 0.7 : emphasized || watchColor ? 1 : 0.85,
        }}
        markerEnd={undefined}
      />
      {/* Mass core, painted over the main stroke and following the same path
          and dash so it reads as one line with a coloured centre rather than
          two overlapping edges. Non-interactive: the BaseEdge underneath keeps
          all hit-testing. */}
      {massCore && (
        <path
          d={edgePath}
          fill="none"
          stroke={massCore}
          strokeWidth={Math.max(1, (watchColor ? strokeWidth + 1 : strokeWidth) - 2.5)}
          strokeDasharray={dash}
          strokeLinecap="round"
          pointerEvents="none"
          opacity={conn?.dimmed ? 0.1 : conn?.spaceOut && !emphasized ? 0.3 : 0.95}
        />
      )}
      {/* The selected link: marching dashes over it, so it stands out from
          the other lit links of a hovered system -- it's the one Shift + drag
          or Shift + click on a side dot will move. Non-interactive. */}
      {selected && (
        <path
          d={edgePath}
          className="connection-picked"
          fill="none"
          strokeWidth={Math.max(2, strokeWidth - 2)}
          pointerEvents="none"
        />
      )}
      <EdgeLabelRenderer>
        {broken && (
          <div
            ref={labelRef}
            className="connection-break"
            title={t('mapEdge.broken')}
            // Lift above a highlighted edge (zIndex 10) so the marker isn't
            // drawn under the hover-elevated line.
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`, zIndex: highlighted ? 1001 : undefined }}
            onClick={() => selectConnection(id)}
          >
            &#9986;
          </div>
        )}
        {!broken && (() => {
          const typeNode = isCyno
            ? <span className="connection-label__cyno" style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                <span>CJ{cynoLy != null ? ` ${cynoLy.toFixed(1)}ly` : ''}</span>
                {cynoLy != null && classesInRange(cynoLy, jdc, cynoHighsec).length > 0 && (
                  <span style={{ display: 'inline-flex', gap: 4 }}>
                    {classesInRange(cynoLy, jdc, cynoHighsec).map((c) => (
                      <span key={c.key} title={c.label}
                        style={{ width: 6, height: 6, borderRadius: '50%', background: c.color, display: 'inline-block' }} />
                    ))}
                  </span>
                )}
              </span>
            : isJumpgate
            ? <span className="connection-label__jumpgate">JG</span>
            : isGate
              ? <span className="connection-label__gate">G</span>
              : conn?.type
                ? <span className="connection-label__type">
                    {conn.type}
                    {sizeText && <span className={`connection-label__size${sizeRestrictive ? ' connection-label__size--limit' : ''}`}>{sizeText}</span>}
                  </span>
                // Typeless wormhole normally shows no badge; surface a "WH" one
                // while hovered so every traced link reveals its jump type. A
                // size set on it keeps the badge up: the size lives in it, and
                // hiding it on mouse-out made the size seem to vanish.
                : highlighted || sizeText
                  ? <span className="connection-label__type">
                      WH
                      {sizeText && <span className={`connection-label__size${sizeRestrictive ? ' connection-label__size--limit' : ''}`}>{sizeText}</span>}
                    </span>
                  : null;
          const massNode = !noLifetime && massLabel
            ? <span className={massLabel.cls}>{massLabel.text}</span>
            : null;
          const timeNode = !noLifetime && timeLabel
            ? <span className={timeLabel.cls}>{timeLabel.text}</span>
            : null;
          // Corp/alliance-shared flag: an icon badge beside the type, its note
          // (if any) revealed by the global [data-tooltip] layer on hover.
          const flagIcon = conn?.flagIcon || null;
          const flagNode = flagIcon
            ? (
              <span
                className={`connection-label__flag${conn?.flagBlink ? ' connection-label__flag--blink' : ''}`}
                // Custom flag colour drives the icon, badge and blink via the
                // --flag-color CSS var (falls back to the default amber). Only a
                // validated #rrggbb reaches here (server-checked), so it's safe
                // to feed into the inline custom property.
                style={conn?.flagColor ? ({ '--flag-color': conn.flagColor } as CSSProperties) : undefined}
                data-tooltip={conn?.flagNote || undefined}
                onClick={(e) => { e.stopPropagation(); selectConnection(id); }}
              >
                <DynamicIcon name={flagIcon} size={14} weight="fill" />
              </span>
            )
            : null;
          const count = (typeNode ? 1 : 0) + (massNode ? 1 : 0) + (timeNode ? 1 : 0) + (flagNode ? 1 : 0);
          const labelStyle: CSSProperties = {
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            zIndex: highlighted ? 1001 : undefined,
          };

          // Folded: a marker in place of the label (nothing at all when there
          // is nothing to show). A flag stays out: it was set to be seen.
          if (folded && (count > 0 || firstSig || lastSig)) {
            return (
              <div ref={labelRef} className="connection-label" style={labelStyle}>
                <div className="connection-label__row">
                  <button
                    type="button"
                    className="connection-label__fold"
                    aria-label={t('mapEdge.showInfo')}
                    data-tooltip={t('mapEdge.showInfo')}
                    onClick={(e) => { e.stopPropagation(); setOpen(true); }}
                  >
                    <InfoIcon size={12} weight="bold" />
                  </button>
                  {flagNode}
                </div>
              </div>
            );
          }
          const onLabelClick = infoMode === 'folded'
            ? (e: MouseEvent) => { e.stopPropagation(); setOpen(false); }
            : () => selectConnection(id);

          return (
            <div
              ref={labelRef}
              className="connection-label"
              // Lift above a highlighted edge (zIndex 10) — the edge-label
              // layer has no stacking context, so the label's own z-index wins
              // against the hover-elevated line and the badge stays readable.
              style={labelStyle}
              onClick={onLabelClick}
              title={infoMode === 'folded' ? t('mapEdge.hideInfo') : undefined}
            >
              {count > 0 || firstSig || lastSig ? (
                <div className="connection-label__sigs">
                  {firstSig}
                  {count > 0 && (
                    <div className="connection-label__stack">
                      {(typeNode || flagNode) && <div className="connection-label__row">{typeNode}{flagNode}</div>}
                      {massNode && <div className="connection-label__row">{massNode}</div>}
                      {timeNode && <div className="connection-label__row">{timeNode}</div>}
                    </div>
                  )}
                  {lastSig}
                </div>
              ) : null}
            </div>
          );
        })()}
      </EdgeLabelRenderer>
    </>
  );
});

ConnectionEdge.displayName = 'ConnectionEdge';
