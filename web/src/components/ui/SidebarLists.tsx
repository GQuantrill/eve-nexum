// The sidebar's live lists: Chain to-do, What dies next, Recent changes, Who's
// on the map, Legend, and Notes & drawings. Each reads what the map already
// has; only Recent changes asks the server (the map history, owner and admins).
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMapStore } from '../../store/mapStore';
import { usePresenceStore } from '../../store/presenceStore';
import { useMapNotesStore, type MapNote } from '../../store/mapNotesStore';
import { useMissingStatics } from '../../hooks/useMissingStatics';
import { useWormholeTypes } from '../../hooks/useWormholeTypes';
import { useAuth } from '../../context/AuthContext';
import { useMapAccess } from '../../settings/access';
import { chainTodo, dyingNext, hopsFrom } from '../../utils/sidebarLists';
import { effectiveExpiryMs } from '../../utils/whLifetime';
import { shortAge } from '../../utils/scanAge';
import { systemDisplayName } from '../../utils/systemName';
import { timeAgo } from '../../i18n/format';
import { api } from '../../api/client';
import { charPortrait } from '../../utils/eveImages';
import { MapAuditModal } from './MapAuditModal';
import type { MapSystem } from '../../types';

const LIST_MAX = 30;

function useSystemsById(): Map<string, MapSystem> {
  const systems = useMapStore((s) => s.map.systems);
  return useMemo(() => new Map(systems.map((s) => [s.id, s])), [systems]);
}

/** The time on screen, to the minute, so countdowns and ages move. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** Jumps from you; says so when you aren't in any of the map's systems. */
function hopsText(t: TFunction, at: string | null, hops: number | null): string {
  if (!at) return t('sideLists.youOffMap');
  return hops == null ? t('sideLists.offChain') : hops === 0 ? t('sideLists.here') : t('sideLists.hops', { count: hops });
}

/** "2h 15m", "45m". */
function leftText(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

function Row({ onClick, title, sub, meta }: { onClick?: () => void; title: string; sub?: string; meta?: string }) {
  return (
    <button type="button" className="side-list__row" onClick={onClick} disabled={!onClick}>
      <span className="side-list__main">
        <span className="side-list__title">{title}</span>
        {sub && <span className="side-list__sub">{sub}</span>}
      </span>
      {meta && <span className="side-list__meta">{meta}</span>}
    </button>
  );
}

export function ChainTodoList() {
  const { t } = useTranslation();
  const systems = useMapStore((s) => s.map.systems);
  const links = useMapStore((s) => s.map.connections);
  const lastScan = useMapStore((s) => s.lastScanBySystem);
  const scan = useMapStore((s) => s.scanBySystem);
  const at = useMapStore((s) => s.currentSystemId);
  const centre = useMapStore((s) => s.requestCenterOnNode);
  const missing = useMissingStatics();
  const byId = useSystemsById();
  const now = useMinute();
  const rows = useMemo(
    () => chainTodo({ systems, links, missing, lastScan, scan, at, now }),
    [systems, links, missing, lastScan, scan, at, now],
  );
  return (
    <>
      <div className="map-sidebar__hint">{t('sideLists.todo.hint')}</div>
      {rows.length === 0 && <div className="side-list__empty">{t('sideLists.todo.empty')}</div>}
      <div className="side-list">
        {rows.slice(0, LIST_MAX).map((r) => {
          const parts: string[] = [];
          if (r.statics.length) parts.push(t('sideLists.todo.statics', { codes: r.statics.join(', ') }));
          if (r.unscanned) parts.push(t('sideLists.todo.unscanned', { count: r.unscanned }));
          if (r.untyped) parts.push(t('sideLists.todo.untyped', { count: r.untyped }));
          if (r.stale) parts.push(r.lastScan == null ? t('sideLists.todo.never') : t('sideLists.todo.stale', { age: shortAge(r.lastScan, now) }));
          const s = byId.get(r.systemId);
          return (
            <Row key={r.systemId} onClick={() => centre(r.systemId)}
              title={s ? systemDisplayName(s) : '?'} sub={parts.join(' · ')} meta={hopsText(t, at, r.hops)} />
          );
        })}
      </div>
    </>
  );
}

export function DyingNextList() {
  const { t } = useTranslation();
  const links = useMapStore((s) => s.map.connections);
  const at = useMapStore((s) => s.currentSystemId);
  const centre = useMapStore((s) => s.requestCenterOnNode);
  const selectConnection = useMapStore((s) => s.selectConnection);
  const types = useWormholeTypes();
  const byId = useSystemsById();
  const now = useMinute();
  const rows = useMemo(() => {
    const conn = new Map(links.map((c) => [c.id, c]));
    return dyingNext({ links, at, limit: LIST_MAX, expiryOf: (id) => effectiveExpiryMs(conn.get(id)!, types) });
  }, [links, at, types]);
  const name = (id: string) => { const s = byId.get(id); return s ? systemDisplayName(s) : '?'; };
  return (
    <>
      <div className="map-sidebar__hint">{t('sideLists.dying.hint')}</div>
      {rows.length === 0 && <div className="side-list__empty">{t('sideLists.dying.empty')}</div>}
      <div className="side-list">
        {rows.map((r) => {
          const life = r.expiresAt == null ? t('sideLists.dying.unknown')
            : r.expiresAt <= now ? t('sideLists.dying.overdue')
            : t('sideLists.dying.left', { time: leftText(r.expiresAt - now) });
          const parts = [life];
          if (r.massStatus === 'critical') parts.push(t('sideLists.dying.crit'));
          else if (r.massStatus === 'destabilized') parts.push(t('sideLists.dying.reduced'));
          if (r.lost) parts.push(t('sideLists.dying.lost', { count: r.lost }));
          return (
            <Row key={r.connId} onClick={() => { centre(r.near); selectConnection(r.connId); }}
              title={`${name(r.near)} \u2192 ${name(r.far)}`} sub={parts.join(' · ')} />
          );
        })}
      </div>
    </>
  );
}

interface AuditEntry {
  id: string;
  createdAt: string;
  action: string;
  subject: string | null;
  characterName: string | null;
}

export function RecentChangesList() {
  const { t } = useTranslation();
  const mapId = useMapStore((s) => s.activeMapId);
  const systems = useMapStore((s) => s.map.systems);
  const links = useMapStore((s) => s.map.connections);
  const centre = useMapStore((s) => s.requestCenterOnNode);
  const mapName = useMapStore((s) => s.map.name);
  const [auditOpen, setAuditOpen] = useState(false);
  const { canShare } = useMapAccess();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState(false);
  const now = useMinute();
  // Pulled again shortly after the map changes, and once a minute for the rest
  // (signatures and settings change without touching systems or links).
  useEffect(() => {
    if (!mapId || !canShare) return;
    let gone = false;
    const timer = setTimeout(() => {
      api<{ entries: AuditEntry[] }>(`/api/maps/${mapId}/audit`)
        .then((p) => { if (!gone) { setEntries(p.entries.slice(0, 20)); setError(false); } })
        .catch(() => { if (!gone) setError(true); });
    }, 1500);
    return () => { gone = true; clearTimeout(timer); };
  }, [mapId, canShare, systems, links, now]);
  if (!canShare) return <div className="map-sidebar__hint">{t('sideLists.recent.noAccess')}</div>;
  const findSystem = (name: string | null) => (name ? systems.find((s) => s.name === name || s.alias === name) : undefined);
  return (
    <>
      <div className="map-sidebar__hint">{t('sideLists.recent.hint')}</div>
      {error && <div className="map-sidebar__hint map-sidebar__hint--error">{t('sideLists.recent.error')}</div>}
      {entries && entries.length === 0 && <div className="side-list__empty">{t('sideLists.recent.empty')}</div>}
      <div className="side-list">
        {(entries ?? []).map((e) => {
          const sys = e.action.startsWith('system.') ? findSystem(e.subject) : undefined;
          return (
            <Row key={e.id} onClick={sys ? () => centre(sys.id) : undefined}
              title={t(`audit.action.${e.action}` as 'audit.action.system.add', {
                subject: e.subject ?? '?', defaultValue: `${e.action} ${e.subject ?? ''}`.trim(),
              })}
              sub={e.characterName ?? t('audit.unknownPilot')}
              meta={timeAgo(t, Date.parse(e.createdAt))} />
          );
        })}
      </div>
      <button type="button" className="map-sidebar__action" onClick={() => setAuditOpen(true)}>
        {t('sideLists.recent.more')}
      </button>
      {auditOpen && mapId && createPortal(
        <MapAuditModal mapId={mapId} mapName={mapName} onClose={() => setAuditOpen(false)} />,
        document.body,
      )}
    </>
  );
}

export function OnMapList() {
  const { t } = useTranslation();
  const viewers = usePresenceStore((s) => s.viewers);
  const systems = useMapStore((s) => s.map.systems);
  const links = useMapStore((s) => s.map.connections);
  const at = useMapStore((s) => s.currentSystemId);
  const centreEve = useMapStore((s) => s.requestCenterOnEveSystem);
  const { user } = useAuth();
  const mine = useMemo(() => new Set((user?.characters ?? []).map((c) => c.characterId).concat(user ? [user.characterId] : [])), [user]);
  const hops = useMemo(() => hopsFrom(at, links), [at, links]);
  const byEve = useMemo(() => new Map(systems.filter((s) => s.eveSystemId != null).map((s) => [s.eveSystemId!, s])), [systems]);
  // Pilots who hide their presence never report it (hooks/useMapPresence.ts),
  // so the server has nothing to send about them: they can't appear here.
  const rows = Object.values(viewers)
    .map((v) => {
      const sys = v.eveSystemId != null ? byEve.get(v.eveSystemId) : undefined;
      return { v, sys, hops: sys ? hops.get(sys.id) ?? null : null };
    })
    .sort((a, b) => (a.hops ?? Infinity) - (b.hops ?? Infinity) || a.v.characterName.localeCompare(b.v.characterName));
  return (
    <>
      <div className="map-sidebar__hint">{t('sideLists.onMap.hint')}</div>
      {rows.length === 0 && <div className="side-list__empty">{t('sideLists.onMap.empty')}</div>}
      <div className="side-list">
        {rows.map(({ v, sys, hops: h }) => (
          <button key={v.characterId} type="button" className="side-list__row"
            disabled={!sys} onClick={sys ? () => centreEve(v.eveSystemId!) : undefined}>
            <img className="side-list__portrait" src={charPortrait(v.characterId, 32)} alt="" loading="lazy" />
            <span className="side-list__main">
              <span className="side-list__title">
                {v.characterName}{mine.has(v.characterId) ? ` (${t('sideLists.onMap.you')})` : ''}
              </span>
              <span className="side-list__sub">{sys ? systemDisplayName(sys) : t('sideLists.onMap.elsewhere')}</span>
            </span>
            {sys && <span className="side-list__meta">{hopsText(t, at, h)}</span>}
          </button>
        ))}
      </div>
    </>
  );
}

function BoxSwatch({ outline, dashed, fill }: { outline?: string; dashed?: boolean; fill?: string }) {
  return (
    <span className="side-legend__box" aria-hidden="true"
      style={{ borderColor: outline ?? 'transparent', borderStyle: dashed ? 'dashed' : 'solid', background: fill }} />
  );
}

function LegendItem({ swatch, label }: { swatch: ReactNode; label: string }) {
  return <div className="side-legend__item">{swatch}<span>{label}</span></div>;
}

export function LegendList() {
  const { t } = useTranslation();
  const scanAgeOn = useMapStore((s) => s.scanAgeView);
  const missingOn = useMapStore((s) => s.contentFilter.missingStatics);
  const reachOn = useMapStore((s) => s.shipView !== 'any' || s.collapseHours > 0);
  const hasIntel = useMapStore((s) => s.map.systems.some((x) => x.intel));
  const keyOpen = useMapStore((s) => s.mapKeyOpen);
  const setKeyOpen = useMapStore((s) => s.setMapKeyOpen);
  return (
    <>
      <div className="map-sidebar__hint">{t('sideLists.legend.hint')}</div>
      <button type="button" className="map-sidebar__action" aria-expanded={keyOpen}
        onClick={() => setKeyOpen((o) => !o)}>
        {keyOpen ? t('sideLists.legend.closeKey') : t('sideLists.legend.openKey')}
      </button>
      <div className="side-legend__head">{t('sideLists.legend.views')}</div>
      {!scanAgeOn && !missingOn && !reachOn && !hasIntel && (
        <div className="map-sidebar__hint">{t('sideLists.legend.noViews')}</div>
      )}
      {scanAgeOn && (
        <>
          <LegendItem swatch={<BoxSwatch outline="var(--success)" />} label={t('sideLists.legend.scanFresh')} />
          <LegendItem swatch={<BoxSwatch outline="var(--warning)" />} label={t('sideLists.legend.scanRecent')} />
          <LegendItem swatch={<BoxSwatch outline="var(--danger)" />} label={t('sideLists.legend.scanOld')} />
          <LegendItem swatch={<BoxSwatch outline="var(--text-dim)" dashed />} label={t('sideLists.legend.scanNever')} />
        </>
      )}
      {missingOn && <LegendItem swatch={<BoxSwatch outline="var(--warning)" dashed />} label={t('sideLists.legend.staticMissing')} />}
      {reachOn && <LegendItem swatch={<BoxSwatch fill="var(--text-dim)" />} label={t('sideLists.legend.faded')} />}
      {hasIntel && (
        <>
          <LegendItem swatch={<BoxSwatch fill="var(--cv-intel-friendly)" />} label={t('sideLists.legend.intelFriendly')} />
          <LegendItem swatch={<BoxSwatch fill="var(--cv-intel-hostile)" />} label={t('sideLists.legend.intelHostile')} />
          <LegendItem swatch={<BoxSwatch fill="var(--cv-intel-occupied)" />} label={t('sideLists.legend.intelOccupied')} />
          <LegendItem swatch={<BoxSwatch fill="var(--cv-intel-empty)" />} label={t('sideLists.legend.intelEmpty')} />
        </>
      )}
    </>
  );
}

function noteTitle(t: TFunction, n: MapNote): string {
  const first = n.text.trim().split('\n')[0];
  return first || t('sideLists.notes.noText');
}

export function NotesList() {
  const { t } = useTranslation();
  const notes = useMapNotesStore((s) => s.notes);
  const hidden = useMapNotesStore((s) => s.hidden);
  const centrePoint = useMapStore((s) => s.requestCenterOnPoint);
  const rows = Object.values(notes).sort((a, b) => a.kind.localeCompare(b.kind) || noteTitle(t, a).localeCompare(noteTitle(t, b)));
  return (
    <>
      <div className="map-sidebar__hint">{t('sideLists.notes.hint')}</div>
      {hidden && <div className="map-sidebar__hint">{t('sideLists.notes.hidden')}</div>}
      {rows.length === 0 && <div className="side-list__empty">{t('sideLists.notes.empty')}</div>}
      <div className="side-list">
        {rows.map((n) => (
          <Row key={n.id}
            onClick={hidden ? undefined : () => centrePoint({ x: n.x + n.w / 2, y: n.y + n.h / 2 })}
            title={noteTitle(t, n)}
            sub={[t(`sideLists.notes.${n.kind}` as 'sideLists.notes.note'), n.updatedBy ?? n.createdBy].filter(Boolean).join(' · ')} />
        ))}
      </div>
    </>
  );
}
