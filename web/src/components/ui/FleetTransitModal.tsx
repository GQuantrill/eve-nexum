import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { XIcon, TrashIcon } from '../../icons';
import { useMapStore } from '../../store/mapStore';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import { useWormholeTypes } from '../../hooks/useWormholeTypes';
import { useShipMasses } from '../../hooks/useShipMasses';
import { RollFitPaste } from './RollFitPaste';
import { fleetLoad, planTransit, type FleetShip, type HopVerdict } from '../../utils/fleetTransit';

// Fleet transit check (map-tools-design.md, tool 2): pick where from and to,
// list the fleet (hulls by name, or pasted fits), and see the route every ship
// fits through with the mass each hole has left. The route lights up on the
// map while the window is open.

const SHIPS_KEY = 'nexum.fleetTransit.ships';
const ROUND_KEY = 'nexum.fleetTransit.roundTrip';

function loadShips(): FleetShip[] {
  try {
    const v = JSON.parse(localStorage.getItem(SHIPS_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((s) => s && typeof s.kg === 'number' && typeof s.name === 'string') : [];
  } catch { return []; }
}

function mass(kg: number): string {
  if (kg >= 1_000_000_000) return `${(kg / 1_000_000_000).toFixed(2)}B`;
  return `${Math.round(kg / 1_000_000)}M`;
}

const VERDICT_CLASS: Record<HopVerdict, string> = {
  gate: 'ok', ok: 'ok', crits: 'warn', unknown: 'warn', risky: 'warn', no: 'bad', tooBig: 'bad',
};

export function FleetTransitModal() {
  const { t } = useTranslation();
  // Mounted only while open (Toolbar), with a key per target system.
  const open = useMapStore((s) => s.fleetTransit);
  const close = useMapStore((s) => s.closeFleetTransit);
  const systems = useMapStore((s) => s.map.systems);
  const connections = useMapStore((s) => s.map.connections);
  const currentSystemId = useMapStore((s) => s.currentSystemId);
  const setRouteHighlight = useMapStore((s) => s.setRouteHighlight);
  const whTypes = useWormholeTypes();
  const table = useShipMasses();
  useEscapeClose(close, true);

  const nameOf = (id: string) => { const s = systems.find((x) => x.id === id); return s ? (s.alias || s.name) : '?'; };
  const sorted = useMemo(() => [...systems].sort((a, b) => (a.alias || a.name).localeCompare(b.alias || b.name)), [systems]);
  const here = currentSystemId && systems.some((s) => s.id === currentSystemId) ? currentSystemId : '';

  const [from, setFrom] = useState(here);
  const [to, setTo] = useState(open?.to ?? '');
  const [ships, setShips] = useState<FleetShip[]>(loadShips);
  const [roundTrip, setRoundTrip] = useState(() => localStorage.getItem(ROUND_KEY) === '1');
  const [hull, setHull] = useState('');
  const [pasting, setPasting] = useState(false);
  useEffect(() => { try { localStorage.setItem(SHIPS_KEY, JSON.stringify(ships)); } catch { /* storage blocked */ } }, [ships]);
  useEffect(() => { try { localStorage.setItem(ROUND_KEY, roundTrip ? '1' : '0'); } catch { /* storage blocked */ } }, [roundTrip]);

  const addShip = (name: string, kg: number) => setShips((list) => {
    const same = list.find((s) => s.name === name && s.kg === kg);
    return same
      ? list.map((s) => (s === same ? { ...s, count: s.count + 1 } : s))
      : [...list, { id: `${Date.now()}-${list.length}`, name, kg, count: 1 }];
  });
  const hullKey = Object.keys(table.ships).find((k) => k.toLowerCase() === hull.trim().toLowerCase());

  const load = fleetLoad(ships, roundTrip);
  const specOf = (code: string) => whTypes[code];
  const transit = from && to && load.total > 0 ? planTransit(connections, from, to, load, specOf) : null;

  // Light the route on the map while it's shown.
  const routeKey = transit ? transit.hops.map((h) => h.connectionId).join(',') : '';
  useEffect(() => {
    if (!transit || !transit.hops.length) { setRouteHighlight(null); return; }
    setRouteHighlight({
      systemIds: [from, ...transit.hops.map((h) => h.to)],
      connectionIds: transit.hops.map((h) => h.connectionId),
    });
    // routeKey stands for the transit's hops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, from, setRouteHighlight]);

  const summary = !from || !to
    ? t('fleetTransit.pickEnds')
    : load.total <= 0
      ? t('fleetTransit.addShips')
      : !transit
        ? t('fleetTransit.noRoute')
        : `${t(`fleetTransit.verdict.${transit.verdict}`)} ${t('fleetTransit.jumps', { n: transit.hops.length })}`;

  return createPortal(
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="modal fleet-transit" role="dialog" aria-modal="true" aria-label={t('fleetTransit.title')}>
        <div className="modal__header">
          <h2 className="modal__title">{t('fleetTransit.title')}</h2>
          <button className="icon-btn" onClick={close} aria-label={t('actions.close')}><XIcon size={16} weight="bold" /></button>
        </div>
        <div className="modal__body fleet-transit__body">
          <div className="fleet-transit__ends">
            <label>
              <span className="map-sidebar__label">{t('fleetTransit.from')}</span>
              <select className="map-sidebar__select" value={from} onChange={(e) => setFrom(e.target.value)}>
                <option value="">{t('fleetTransit.pick')}</option>
                {sorted.map((s) => <option key={s.id} value={s.id}>{s.alias || s.name}{s.id === here ? ` (${t('fleetTransit.here')})` : ''}</option>)}
              </select>
            </label>
            <label>
              <span className="map-sidebar__label">{t('fleetTransit.to')}</span>
              <select className="map-sidebar__select" value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">{t('fleetTransit.pick')}</option>
                {sorted.map((s) => <option key={s.id} value={s.id}>{s.alias || s.name}</option>)}
              </select>
            </label>
          </div>

          <div className="map-sidebar__label">{t('fleetTransit.fleet')}</div>
          {ships.length > 0 && (
            <ul className="fleet-transit__ships">
              {ships.map((s) => (
                <li key={s.id}>
                  <span className="fleet-transit__ship">{s.name}</span>
                  <span className="fleet-transit__muted">{mass(s.kg)}</span>
                  <input type="number" min={0} max={999} className="map-sidebar__select fleet-transit__count" value={s.count}
                    aria-label={t('fleetTransit.count', { ship: s.name })}
                    onChange={(e) => setShips((list) => list.map((x) => (x.id === s.id ? { ...x, count: Math.max(0, Math.min(999, Number(e.target.value) || 0)) } : x)))} />
                  <button type="button" className="icon-btn" aria-label={t('fleetTransit.remove', { ship: s.name })}
                    onClick={() => setShips((list) => list.filter((x) => x.id !== s.id))}>
                    <TrashIcon size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="fleet-transit__add">
            <input className="map-sidebar__select" list="fleet-transit-hulls" value={hull} placeholder={t('fleetTransit.hullPlaceholder')}
              aria-label={t('fleetTransit.hullPlaceholder')} spellCheck={false}
              onChange={(e) => setHull(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && hullKey) { addShip(hullKey, table.ships[hullKey]); setHull(''); } }} />
            <datalist id="fleet-transit-hulls">
              {hull.trim().length >= 2 && Object.keys(table.ships).filter((k) => k.toLowerCase().includes(hull.trim().toLowerCase())).slice(0, 30)
                .map((k) => <option key={k} value={k} />)}
            </datalist>
            <button type="button" className="btn btn--ghost" disabled={!hullKey}
              onClick={() => { if (hullKey) { addShip(hullKey, table.ships[hullKey]); setHull(''); } }}>
              {t('fleetTransit.add')}
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setPasting((p) => !p)}>{t('fleetTransit.pasteFit')}</button>
          </div>
          {pasting && (
            <RollFitPaste massShort={mass} onClose={() => setPasting(false)}
              onAdd={(name, coldKg) => { addShip(name, coldKg); setPasting(false); }} />
          )}
          <label className="fleet-transit__round">
            <input type="checkbox" checked={roundTrip} onChange={(e) => setRoundTrip(e.target.checked)} />
            {t('fleetTransit.roundTrip')}
          </label>
          {load.total > 0 && (
            <div className="fleet-transit__muted">
              {t('fleetTransit.load', { total: mass(load.total), heaviest: mass(load.heaviest) })}
            </div>
          )}

          <div className={`fleet-transit__summary fleet-transit__summary--${transit ? VERDICT_CLASS[transit.verdict] : 'none'}`}>{summary}</div>
          {transit && transit.hops.length > 0 && (
            <ol className="fleet-transit__hops">
              {transit.hops.map((h) => {
                const c = connections.find((x) => x.id === h.connectionId);
                return (
                  <li key={h.connectionId} className={`fleet-transit__hop fleet-transit__hop--${VERDICT_CLASS[h.verdict]}`}>
                    <span className="fleet-transit__route">{nameOf(h.from)} → {nameOf(h.to)}</span>
                    <span className="fleet-transit__muted">
                      {h.hole
                        ? <>
                            {c?.type ?? '?'} · {t('fleetTransit.perJump', { kg: mass(h.hole.perJump) })}
                            {h.hole.left ? <> · {t('fleetTransit.left', { lo: mass(h.hole.left.lo), hi: mass(h.hole.left.hi) })}</> : null}
                          </>
                        : t('fleetTransit.gate')}
                    </span>
                    <span className="fleet-transit__verdict">{t(`fleetTransit.hop.${h.verdict}`)}</span>
                  </li>
                );
              })}
            </ol>
          )}
          <p className="map-sidebar__hint">{t('fleetTransit.note')}</p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
