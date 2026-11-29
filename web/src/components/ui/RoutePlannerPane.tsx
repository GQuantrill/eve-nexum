import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouteToRequests } from '../../utils/routePlannerTarget';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { useSearchKeys } from '../../hooks/useSearchKeys';
import { useEsiSearch, systemResultLabel } from '../../hooks/useEsiSearch';
import { useRoute, type LocalRouting, type LocalRouteMode } from '../../hooks/useRoute';
import { useUserSetting } from '../../hooks/useUserSetting';
import { Select } from './Select';
import { useRouteOrigin } from '../../hooks/useRouteOrigin';
import { useMapStore } from '../../store/mapStore';
import { useSystemAlias } from '../../hooks/useSystemAlias';
import { RouteSquares } from './routeUi';
import { canSetAutopilot } from '../../utils/routeActions';
import { setDestination, addWaypoint } from '../../api/waypoint';
import { useCharacterLocation } from '../../hooks/useCharacterLocation';
import { routeMapHighlight } from '../../utils/routeMapHighlight';
import { jumps as jumpsLabel } from '../../i18n/format';
import { XIcon, ArrowsLeftRightIcon, CrosshairIcon } from '../../icons';

// Plan a route between any two systems in New Eden.
//
// Every other routing surface in the app (Closest Systems, Clones, Fleet, A0,
// Scout Connections, Chain Exits) routes FROM the pilot's current position to
// somewhere the app already knows about. This is the one place both ends are
// yours to choose -- which is what people arrive expecting, having used
// Pathfinder or Dotlan.
//
// It owns no routing logic: /api/route has always accepted an arbitrary origin,
// and useRoute already takes it as a parameter, so this is a picker and a
// renderer over machinery that was already general.
//
// Note it deliberately does NOT use SystemCombobox, which is scoped to systems
// on the current map -- Jita to Amarr has nothing to do with any map.

interface Picked { id: number; name: string }

// Most alias matches listed above the search results. Aliases are a handful per
// map, so this only bites on a very short query.
const MAX_ALIAS_MATCHES = 5;

/** The picked system as the pilot knows it: its alias on this map when it has
 *  one, with the real name alongside so the two never get confused. */
function PickedName({ name }: { name: string }) {
  const aliasName = useSystemAlias();
  const shown = aliasName(name);
  return (
    <span className="route-planner__picked-name">
      <strong>{shown}</strong>
      {shown !== name && <span className="route-planner__real-name">{name}</span>}
    </span>
  );
}

interface SavedPlan {
  id: string;
  name: string;
  fromEveId: number;
  toEveId:   number;
  fromName:  string | null;
  toName:    string | null;
}

/**
 * Search any system by name and hold the pick. Built on useEsiSearch over the
 * shared `.search-results` dropdown styling.
 *
 * JumpPlannerModal has a similar field, but it is welded to that feature --
 * corp structures and NPC stations above the system results, and an LS/NS-only
 * filter because a jump drive cannot reach anywhere else. Rebuilding that one
 * on this is a worthwhile follow-up; doing it here would mean refactoring a
 * shipped feature to land a new one.
 */
function SystemSearchField({ label, value, onPick, extra }: {
  label:  string;
  value:  Picked | null;
  onPick: (v: Picked | null) => void;
  extra?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const { results, loading } = useEsiSearch(query);

  // Systems on the current map whose ALIAS matches, so "home" finds the system
  // you've called home. ESI only knows real names, so these come from the map
  // and sit above its results, which drop any system already listed here.
  const systems = useMapStore((s) => s.map.systems);
  const aliasMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const seen = new Set<number>();
    const out: Array<{ id: number; name: string; alias: string }> = [];
    for (const s of systems) {
      const alias = s.alias?.trim();
      if (!alias || s.eveSystemId == null || seen.has(s.eveSystemId)) continue;
      if (!alias.toLowerCase().includes(q)) continue;
      seen.add(s.eveSystemId);
      out.push({ id: s.eveSystemId, name: s.name, alias });
      if (out.length >= MAX_ALIAS_MATCHES) break;
    }
    return out;
  }, [systems, query]);
  const aliasIds = new Set(aliasMatches.map((m) => m.id));
  const esiResults = results.filter((r) => !aliasIds.has(r.id));

  const open = query.trim().length >= 2 && (esiResults.length > 0 || aliasMatches.length > 0 || loading);

  const pick = (r: { id: number; name: string }) => { onPick({ id: r.id, name: r.name }); setQuery(''); };
  // One list for the keys, in the order shown: alias matches, then ESI's. An
  // alias row is matched on the alias, since that's what was typed.
  const listed = [
    ...aliasMatches.map((m) => ({ id: m.id, name: m.name, typed: m.alias })),
    ...esiResults.map((r) => ({ id: r.id, name: r.name, typed: r.name })),
  ];
  const keys = useSearchKeys(listed, query, (r) => r.typed, pick);
  const activeClass = (i: number) => `search-results__item${i === keys.active ? ' search-results__item--active' : ''}`;

  return (
    <div className="route-planner__field">
      <div className="route-planner__label">{label}</div>
      {value ? (
        <div className="route-planner__picked">
          <PickedName name={value.name} />
          <span className="route-planner__picked-actions">
            {extra}
            <button
              type="button"
              className="icon-btn"
              onClick={() => onPick(null)}
              title={t('routePlanner.clearField')}
              aria-label={t('routePlanner.clearField')}
            >
              <XIcon size={12} weight="bold" />
            </button>
          </span>
        </div>
      ) : (
        <div className="route-planner__search">
          <input
            className="chains-new__name"
            type="text"
            value={query}
            placeholder={t('routePlanner.searchSystem')}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={keys.onKeyDown}
            role="combobox"
            aria-expanded={open}
            aria-autocomplete="list"
          />
          {extra}
          {open && (
            <ul className="search-results">
              {aliasMatches.map((m, i) => (
                <li
                  key={`alias-${m.id}`}
                  className={activeClass(i)}
                  role="option"
                  aria-selected={i === keys.active}
                  onMouseEnter={() => keys.setActive(i)}
                  onClick={() => pick(m)}
                >
                  {m.alias}
                  <span className="search-results__class">{m.name}</span>
                </li>
              ))}
              {loading && esiResults.length === 0 && aliasMatches.length === 0 && (
                <li className="search-results__item route-planner__status">{t('routePlanner.searching')}</li>
              )}
              {esiResults.map((r, j) => (
                <li
                  key={r.id}
                  className={activeClass(aliasMatches.length + j)}
                  role="option"
                  aria-selected={aliasMatches.length + j === keys.active}
                  onMouseEnter={() => keys.setActive(aliasMatches.length + j)}
                  onClick={() => pick(r)}
                >
                  {r.name}
                  <span className="search-results__class">{systemResultLabel(r)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

const ROUTING_KEY = 'nexum.routePlanner.routing';
const THERA_TURNUR_KEY = 'nexum.routePlanner.theraTurnur';
const WORMHOLES_KEY = 'nexum.routePlanner.wormholes';
// Avoid danger's strictness: extra jumps one recent kill is worth (server default).
const DANGER_WEIGHT_KEY = 'nexum.routePlanner.dangerWeight';
const DANGER_WEIGHT_DEFAULT = 4;
const ROUTINGS = ['global', 'shortest', 'secure', 'safer'] as const;
type Routing = (typeof ROUTINGS)[number];
const isRouting = (v: unknown): v is Routing => (ROUTINGS as readonly unknown[]).includes(v);

export function RoutePlannerPane() {
  const { t } = useTranslation();
  const origin = useRouteOrigin();
  const aliasName = useSystemAlias();

  // THREE states, not two, because "cleared" and "follow me" are different
  // intents that used to share `null`:
  //   undefined  follow my current location (the default, tracks as you fly)
  //   null       deliberately emptied -- stay empty, waiting for a start system
  //   Picked     a system chosen by hand
  // Collapsing the first two meant the clear button set "follow me", which
  // instantly refilled the field with the pilot's system: the field could not
  // be emptied at all.
  //
  // Derived rather than copied into state on a timer -- syncing it would fight
  // the location poll.
  const [fromOverride, setFromOverride] = useState<Picked | null | undefined>(undefined);
  const [to, setTo] = useState<Picked | null>(null);
  // "Route to here" / "Route from here" from the map's right-click menu.
  useRouteToRequests((t) => {
    const picked = { id: t.id, name: t.name };
    if (t.end === 'to') setTo(picked); else setFromOverride(picked);
  });
  const from: Picked | null = fromOverride !== undefined
    ? fromOverride
    : (origin.systemId != null ? { id: origin.systemId, name: origin.name ?? String(origin.systemId) } : null);
  const followingPilot = fromOverride === undefined && origin.systemId != null;

  // The planner's own routing: 'global' follows the route settings every
  // other pane uses; anything else applies here only, for trying a route a
  // few ways without changing how the rest of the map routes.
  const globalMode = useMapStore((s) => s.routeMode);
  const [routingRaw, setRouting] = useUserSetting<string>(ROUTING_KEY, 'global');
  const [theraTurnur, setTheraTurnur] = useUserSetting<boolean>(THERA_TURNUR_KEY, false);
  const [wormholes, setWormholes] = useUserSetting<boolean>(WORMHOLES_KEY, false);
  const [dangerRaw, setDangerWeight] = useUserSetting<number>(DANGER_WEIGHT_KEY, DANGER_WEIGHT_DEFAULT);
  const dangerWeight = Number.isInteger(dangerRaw) && dangerRaw >= 1 && dangerRaw <= 10 ? dangerRaw : DANGER_WEIGHT_DEFAULT;
  const routing: Routing = isRouting(routingRaw) ? routingRaw : 'global';
  const local: LocalRouting | undefined = routing === 'global' ? undefined : { mode: routing, theraTurnur: !!theraTurnur, wormholes: !!wormholes, dangerWeight };
  const routeMode: LocalRouteMode = local?.mode ?? globalMode;

  // Only ask for a route once both ends are known and distinct.
  const targets = from && to && from.id !== to.id ? [to.id] : [];
  const routes = useRoute(from?.id ?? null, targets, 'active', { local });
  const route = to ? routes[String(to.id)] : undefined;

  // Set Route: the autopilot goes to From first, then To. EVE's waypoint list
  // runs in order and Set Destination clears it, so From goes as the
  // destination and To is added after it. Skipped when the pilot is already
  // in From, as the game would only treat it as reached.
  const location = useCharacterLocation();
  const setRoute = async () => {
    if (!from || !to) return;
    const here = location.online ? location.system?.eveSystemId : null;
    try {
      if (here === from.id) { await setDestination(to.id, to.name); return; }
      await setDestination(from.id, from.name);
      await addWaypoint(to.id, to.name);
    } catch { /* toasted by the waypoint helpers */ }
  };

  // Highlight on map: the route's systems and links on the open map, until
  // turned off, the route changes to nothing on this map, or the pane closes.
  const [highlightOn, setHighlightOn] = useState(false);
  const mapSystems     = useMapStore((s) => s.map.systems);
  const mapConnections = useMapStore((s) => s.map.connections);
  const setPinnedHighlight = useMapStore((s) => s.setPinnedRouteHighlight);
  const onMap = useMemo(
    () => (route ? routeMapHighlight(route, mapSystems, mapConnections) : null),
    [route, mapSystems, mapConnections],
  );
  useEffect(() => {
    setPinnedHighlight(highlightOn ? onMap : null);
  }, [highlightOn, onMap, setPinnedHighlight]);
  useEffect(() => () => setPinnedHighlight(null), [setPinnedHighlight]);

  const swap = () => {
    if (!from || !to) return;
    setFromOverride(to);
    setTo(from);
  };

  // ── Saved plans ─────────────────────────────────────────────────────────
  const [plans, setPlans] = useState<SavedPlan[]>([]);
  const [saveName, setSaveName] = useState('');
  const [busy, setBusy] = useState(false);
  const loadedOnce = useRef(false);

  const refreshPlans = useCallback(() => {
    api<SavedPlan[]>('/api/route-plans')
      .then(setPlans)
      .catch(() => setPlans([]));
  }, []);

  useEffect(() => {
    if (loadedOnce.current) return;
    loadedOnce.current = true;
    refreshPlans();
  }, [refreshPlans]);

  const savePlan = () => {
    if (!from || !to || !saveName.trim() || busy) return;
    setBusy(true);
    api<{ id: string }>('/api/route-plans', {
      method: 'POST',
      body: JSON.stringify({ name: saveName.trim(), fromEveId: from.id, toEveId: to.id }),
    })
      .then(() => { setSaveName(''); refreshPlans(); })
      .catch(() => { /* the list simply doesn't gain a row */ })
      .finally(() => setBusy(false));
  };

  const deletePlan = (id: string) => {
    api(`/api/route-plans/${id}`, { method: 'DELETE' })
      .then(refreshPlans)
      .catch(() => { /* leave the row; a refresh will correct it */ });
  };

  const loadPlan = (p: SavedPlan) => {
    setFromOverride({ id: p.fromEveId, name: p.fromName ?? String(p.fromEveId) });
    setTo({ id: p.toEveId, name: p.toName ?? String(p.toEveId) });
  };

  return (
    <div className="scout-pane route-planner">
      <SystemSearchField
        label={t('routePlanner.from')}
        value={from}
        onPick={setFromOverride}
        extra={!followingPilot && origin.systemId != null ? (
          <button
            type="button"
            className="icon-btn"
            onClick={() => setFromOverride(undefined)}
            title={t('routePlanner.useMyLocation')}
            aria-label={t('routePlanner.useMyLocation')}
          >
            <CrosshairIcon size={13} weight="regular" />
          </button>
        ) : undefined}
      />

      <div className="route-planner__swap">
        <button
          type="button"
          className="icon-btn"
          onClick={swap}
          disabled={!from || !to}
          title={t('routePlanner.swap')}
          aria-label={t('routePlanner.swap')}
        >
          <ArrowsLeftRightIcon size={14} weight="regular" />
        </button>
      </div>

      <SystemSearchField label={t('routePlanner.to')} value={to} onPick={setTo} />

      <div className="route-planner__routing">
        <span className="route-planner__label">{t('routePlanner.routing')}</span>
        <Select
          value={routing}
          onChange={(v) => setRouting(v)}
          ariaLabel={t('routePlanner.routing')}
          options={ROUTINGS.map((r) => ({ value: r, label: t(`routePlanner.routingOptions.${r}`) }))}
        />
        {local && (
          <label className="route-planner__check">
            <input type="checkbox" checked={!!theraTurnur} onChange={(e) => setTheraTurnur(e.target.checked)} />
            {t('routePlanner.theraTurnur')}
          </label>
        )}
        {local && (
          <label className="route-planner__check">
            <input type="checkbox" checked={!!wormholes} onChange={(e) => setWormholes(e.target.checked)} />
            {t('routePlanner.wormholes')}
          </label>
        )}
      </div>
      {routing === 'safer' && (
        <label className="route-planner__strictness" data-tooltip={t('routePlanner.strictnessHint', { count: dangerWeight })}>
          <span className="route-planner__label">{t('routePlanner.strictness')}</span>
          <input
            type="range" min={1} max={10} step={1} value={dangerWeight}
            onChange={(e) => setDangerWeight(Number(e.target.value))}
            aria-label={t('routePlanner.strictness')}
          />
          <span className="route-planner__strictness-value">{dangerWeight}</span>
        </label>
      )}
      {local && <div className="scout-pane__note">{t('routePlanner.routingLocalHint')}</div>}

      {followingPilot && from && (
        <div className="scout-pane__note scout-pane__note--lastknown">
          {origin.fromLastKnown
            ? t('route.fromLastKnown', { system: aliasName(from.name) })
            : t('routePlanner.followingLocation', { system: aliasName(from.name) })}
        </div>
      )}

      {/* Result. `route === undefined` with both ends chosen means either still
          in flight or genuinely unreachable; the engine omits unreachable
          targets rather than returning a zero-jump entry. */}
      {!from || !to ? (
        <div className="scout-pane__empty">{t('routePlanner.pickBoth')}</div>
      ) : from.id === to.id ? (
        <div className="scout-pane__empty">{t('routePlanner.sameSystem')}</div>
      ) : route ? (
        <div className="route-planner__result">
          <div className="route-planner__jumps">
            {jumpsLabel(t, route.jumps)}
            <span className="route-planner__mode">
              {routeMode === 'safer' ? t('routePlanner.routingOptions.safer')
                : t(routeMode === 'secure' ? 'a0.modeSecure' : 'a0.modeShortest')}
            </span>
          </div>
          <RouteSquares route={route} />
          {canSetAutopilot(route) && (
            <div className="route-planner__actions">
              <button
                type="button"
                className="sys-btn"
                onClick={() => { setDestination(to.id, to.name).catch(() => {}); }}
                data-tooltip={t('routePlanner.setDestinationHint', { to: to.name })}
              >
                {t('waypoint.setDestination')}
              </button>
              <button
                type="button"
                className="sys-btn"
                disabled={!route.path[0]?.kspace}
                onClick={setRoute}
                data-tooltip={route.path[0]?.kspace
                  ? t('routePlanner.setRouteHint', { from: from.name, to: to.name })
                  : t('routePlanner.setRouteJspace', { from: from.name })}
              >
                {t('routePlanner.setRoute')}
              </button>
            </div>
          )}
          <button
            type="button"
            className={`sys-btn${highlightOn && onMap ? ' route-planner__highlight--on' : ''}`}
            aria-pressed={highlightOn && !!onMap}
            disabled={!onMap}
            onClick={() => setHighlightOn((v) => !v)}
            data-tooltip={onMap ? t('routePlanner.highlightHint') : t('routePlanner.highlightNone')}
          >
            {highlightOn && onMap ? t('routePlanner.highlightOff') : t('routePlanner.highlight')}
          </button>
        </div>
      ) : (
        <div className="scout-pane__empty">{t('routePlanner.noRoute')}</div>
      )}

      {/* Save this route: always right under the result. */}
      <div className="route-planner__save">
        <input
          className="chains-new__name"
          value={saveName}
          placeholder={t('routePlanner.nameToSave')}
          onChange={(e) => setSaveName(e.target.value)}
        />
        <button
          type="button"
          className="sys-btn"
          disabled={!from || !to || from.id === to.id || !saveName.trim() || busy}
          onClick={savePlan}
        >
          {t('routePlanner.save')}
        </button>
      </div>

      {/* ── Saved routes ── */}
      <div className="route-planner__saved">
        <div className="route-planner__label">{t('routePlanner.savedHdr')}</div>
        {plans.length === 0 ? (
          <div className="scout-pane__empty">{t('routePlanner.savedEmpty')}</div>
        ) : (
          <div className="route-planner__chips">
            {plans.map((p) => (
              <span key={p.id} className="route-planner__chip">
                <button type="button" onClick={() => loadPlan(p)} title={t('routePlanner.loadPlan')}>
                  <strong>{p.name}</strong>{' '}
                  <span className="route-planner__chip-ends">
                    {p.fromName ? aliasName(p.fromName) : p.fromEveId} → {p.toName ? aliasName(p.toName) : p.toEveId}
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => deletePlan(p.id)}
                  title={t('routePlanner.deletePlan')}
                  aria-label={t('routePlanner.deletePlan')}
                >
                  <XIcon size={11} weight="bold" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
