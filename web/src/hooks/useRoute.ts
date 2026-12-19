import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { useMapStore } from '../store/mapStore';
import { useUserSetting } from './useUserSetting';
import { useScoutFlagRevision } from './useScoutConnections';

// The user's route avoidance list: systems no route of ours passes through.
export const ROUTE_AVOID_KEY = 'nexum.route.avoid';
export interface AvoidedSystem { id: number; name: string }

/** A pane's own routing, in place of the user's global route settings: the
 *  mode, the Thera / Turnur shortcuts and the active map's wormholes.
 *  Everything else (Ansiblex, the avoid list, skipping EOL holes) still
 *  follows the global settings. Only the Route Planner offers it. */
export type LocalRouteMode = 'shortest' | 'secure' | 'safer';
export interface LocalRouting {
  mode: LocalRouteMode; theraTurnur: boolean; wormholes: boolean;
  /** 'safer' only: extra jumps one recent kill is worth, 1-10. */
  dangerWeight?: number;
}

// Metadata for a shortcut hop (wormhole chain link / Thera / Turnur scout
// connection) — mirrors the server EdgeMeta, used to mark the gap between two
// route squares and flag risky holes.
export interface EdgeMeta {
  kind:      'wormhole' | 'thera' | 'turnur' | 'ansiblex';
  eol?:      boolean;
  critical?: boolean;
  frig?:     boolean;
  whType?:   string;
  /** Which of the user's maps contributed this hop — the closest-systems pane
   *  unions them all, so a hole can come from a map that isn't on screen. */
  mapName?:  string;
  /** The signature to warp to in the system the hop leaves, when known. */
  sig?:      string;
}

export interface RoutePathNode {
  id:       number;
  name:     string;
  security: number;
  kspace:   boolean;    // in the stargate graph → can be an autopilot destination
  via?:     EdgeMeta;   // set when the hop INTO this node was a shortcut
}

export interface RouteEntry {
  jumps:       number;
  path:        RoutePathNode[];
  usesSpecial: boolean;  // path traverses a wormhole/Thera/Turnur/Ansiblex hop (informational — the
                         // displayed route won't match EVE autopilot; a k-space destination is still settable)
}

// How long to wait after the map's links change before asking again. The
// store changes first and the write reaches the server a moment later -- an
// undone system delete puts the system back, then POSTs it and its links -- so
// asking at once can read the chain from before the change and keep it.
const CHAIN_SETTLE_MS = 1500;

/**
 * Changes, a moment after it settles, whenever the active map's links do. The
 * server routes through the chain as it has it stored, which none of the
 * request's inputs reflect, so without this a route kept whatever chain it
 * first saw: a link added, cut or brought back by undo never reached it.
 */
function useChainRevision(enabled: boolean): string {
  // Built from the connections array, not inside the selector: a selector runs
  // on every store change (drags, presence, sig ticks), and this sort is the
  // whole chain, once per mounted route pane.
  const connections = useMapStore((s) => s.map.connections);
  const chainKey = useMemo(() => (enabled
    ? connections
        .map((c) => `${c.id}:${c.connectionType}:${c.broken ? 1 : 0}:${c.massStatus ?? ''}:${c.timeStatus ?? ''}`)
        .sort()
        .join('|')
    : ''), [connections, enabled]);
  const [settled, setSettled] = useState(chainKey);
  useEffect(() => {
    if (chainKey === settled) return;
    const t = setTimeout(() => setSettled(chainKey), CHAIN_SETTLE_MS);
    return () => clearTimeout(t);
  }, [chainKey, settled]);
  return settled;
}

/** Avoid danger's strictness: extra jumps one recent kill is worth, 1-10.
 *  The global setting; the Route Planner keeps its own. */
export const ROUTE_DANGER_WEIGHT_KEY = 'nexum.route.dangerWeight';
export const DANGER_WEIGHT_DEFAULT = 4;
export function cleanDangerWeight(v: unknown): number {
  return Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 10 ? (v as number) : DANGER_WEIGHT_DEFAULT;
}

// The server's kill counts move with CCP's hourly snapshot and the live feed.
const DANGER_REFRESH_MS = 5 * 60_000;
function useDangerTick(enabled: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setTick((n) => n + 1), DANGER_REFRESH_MS);
    return () => clearInterval(id);
  }, [enabled]);
  return enabled ? tick : 0;
}

/**
 * Fetch shortest-route jump count + path from `from` to each of `targets`.
 * Routing mode is read from the user prefs store ('shortest' for fewest jumps,
 * 'secure' for HS-preferring Dijkstra). Three opt-in toggles splice shortcut
 * edges into the graph: Thera / Turnur scout connections and mapped wormhole
 * chains. JSON object keys are strings, so callers look up via
 * `routes[String(id)]`.
 *
 * `whScope` decides which maps' wormhole/Ansiblex chains are spliced in:
 *   - 'active' (default): only the active map — for panes tied to the current
 *     chain (A0, scout connections, fleet, proximity).
 *   - 'all': every map the user can see, unioned server-side — for the Closest
 *     Systems pane, a per-user tool where the chain you're actually in should
 *     route regardless of which tab is active.
 *
 * `viaScout` forces one scout hub's shortcut edges ON regardless of the user's
 * route settings, for the pane that lists that hub's exits. Reaching a Turnur
 * exit means going through Turnur, so a route that refuses to use the hole
 * describes a journey nobody would make — it was sending people the long way
 * round, or through the *other* hub entirely. The other hub still follows the
 * user's own setting, as do mapped chains and Ansiblex bridges.
 *
 * The trade: most rows become "distance to the hub, plus the hole", so they
 * bunch together and the shortest-route sort separates them less than it did.
 * A number that describes the actual trip is worth more than a spread.
 */
/** Targets per request. A big map (1,000+ k-space systems) made one address
 *  too long for the proxy in front of the server (414), so the list is
 *  split; each batch is the same single-source search, merged here. */
export const ROUTE_BATCH = 400;

export function routeUrls(from: number, targetsKey: string, rest: string): string[] {
  const ids = targetsKey.split(',');
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += ROUTE_BATCH) {
    out.push(`/api/route?from=${from}&to=${ids.slice(i, i + ROUTE_BATCH).join(',')}${rest}`);
  }
  return out;
}

export function useRoute(
  from: number | null,
  targets: number[],
  whScope: 'active' | 'all' = 'active',
  opts: { viaScout?: 'thera' | 'turnur'; local?: LocalRouting } = {},
): Record<string, RouteEntry> {
  return useRouteResult(from, targets, whScope, opts).routes;
}

/** useRoute, plus whether the answer is in for the current request: lets a
 *  pane tell "still asking" from "asked, and nothing is reachable". */
export function useRouteResult(
  from: number | null,
  targets: number[],
  whScope: 'active' | 'all' = 'active',
  opts: { viaScout?: 'thera' | 'turnur'; local?: LocalRouting } = {},
): { routes: Record<string, RouteEntry>; settled: boolean } {
  const [data, setData] = useState<{ url: string | null; routes: Record<string, RouteEntry> }>({ url: null, routes: {} });
  const globalMode  = useMapStore((s) => s.routeMode);
  const routeMode: LocalRouteMode = opts.local?.mode ?? globalMode;
  const activeMapId = useMapStore((s) => s.activeMapId);
  const [inclThera]     = useUserSetting<boolean>('nexum.route.includeThera', false);
  const [inclTurnur]    = useUserSetting<boolean>('nexum.route.includeTurnur', false);
  const [inclWormholes] = useUserSetting<boolean>('nexum.route.includeWormholes', false);
  const [inclAnsiblex]  = useUserSetting<boolean>('nexum.route.includeAnsiblex', false);
  const [avoidEol]      = useUserSetting<boolean>('nexum.route.avoidEol', false);
  const [avoided]       = useUserSetting<AvoidedSystem[]>(ROUTE_AVOID_KEY, []);
  const [globalDanger]  = useUserSetting<number>(ROUTE_DANGER_WEIGHT_KEY, DANGER_WEIGHT_DEFAULT);
  const avoidKey = (Array.isArray(avoided) ? avoided : [])
    .map((a) => a.id).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b).join(',');
  // Bumped when a scout connection is flagged/unflagged collapsed. The server
  // reads the flags, but they're invisible to this request's inputs, so without
  // this the stale route would stand.
  const flagRevision = useScoutFlagRevision();
  // A 'safer' route steers round the kills of the last hour, which change
  // while the request doesn't: ask again every few minutes.
  const dangerTick = useDangerTick(routeMode === 'safer');

  const allScope = whScope === 'all';
  const targetsKey = [...targets].sort((a, b) => a - b).join(',');
  // A scout pane's own hub always counts: you're looking at Turnur's holes, so
  // the trip through one of them is the trip. The OTHER hub follows the user's
  // route settings, so a route only borrows a shortcut they've opted into.
  const local = opts.local;
  const wantThera  = (local ? local.theraTurnur : inclThera)  || opts.viaScout === 'thera';
  const wantTurnur = (local ? local.theraTurnur : inclTurnur) || opts.viaScout === 'turnur';
  // In 'all' scope the server resolves the map set itself, so no active map is
  // required — the chains still apply when routing from another region's tab.
  const wantWh   = (local ? local.wormholes : inclWormholes) && (allScope || !!activeMapId);
  const wantAnsi = inclAnsiblex  && (allScope || !!activeMapId);
  const chainRevision = useChainRevision(wantWh || wantAnsi);

  // The request, as a pure function of the inputs; null when there's nothing to ask.
  // `url` is the request's identity (all targets); it's sent in batches.
  let url: string | null = null;
  let rest = '';
  if (from && targetsKey) {
    rest = `&mode=${routeMode}`;
    if (routeMode === 'safer') rest += `&dangerWeight=${cleanDangerWeight(local?.dangerWeight ?? globalDanger)}`;
    if (wantThera)  rest += '&includeThera=true';
    if (wantTurnur) rest += '&includeTurnur=true';
    if (wantWh)     rest += '&includeWormholes=true';
    if (wantAnsi)   rest += '&includeAnsiblex=true';
    if (avoidEol && (wantThera || wantTurnur || wantWh)) rest += '&avoidEol=true';
    if (avoidKey)   rest += `&avoid=${avoidKey}`;
    if (wantWh || wantAnsi) rest += allScope ? '&whScope=all' : `&mapId=${activeMapId}`;
    url = `/api/route?from=${from}&to=${targetsKey}${rest}`;
  }

  useEffect(() => {
    if (!url) {
      // Deliberate: clears this pane's own state when the record it shows changes.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setData({ url: null, routes: {} });
      return;
    }
    let cancelled = false;
    const asked = url;
    Promise.all(routeUrls(from!, targetsKey, rest).map((u) => api<Record<string, RouteEntry>>(u)))
      .then(rs => { if (!cancelled) setData({ url: asked, routes: Object.assign({}, ...rs) }); })
      .catch(() => { if (!cancelled) setData({ url: asked, routes: {} }); });
    return () => { cancelled = true; };
    // flagRevision / chainRevision: the server's inputs changed though the url didn't.
  // from/targetsKey/rest are all inside url.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, flagRevision, chainRevision, dangerTick]);

  // Settled when the answer held is the one for the current request.
  return { routes: data.routes, settled: url !== null && data.url === url };
}

/** The route options useRoute sends, as a JSON body, for requests that aren't
 *  a single from/to list (the Closest Systems suggestions). Same settings,
 *  same rules: shortcuts only where the user turned them on. */
export interface RouteOptionsBody {
  mode: string;
  includeThera?: boolean;
  includeTurnur?: boolean;
  includeWormholes?: boolean;
  includeAnsiblex?: boolean;
  avoidEol?: boolean;
  avoid?: number[];
  dangerWeight?: number;
  whScope?: 'all';
  mapId?: string;
}

export function useRouteOptions(whScope: 'active' | 'all'): { body: RouteOptionsBody; revision: string } {
  const routeMode   = useMapStore((s) => s.routeMode);
  const activeMapId = useMapStore((s) => s.activeMapId);
  const [inclThera]     = useUserSetting<boolean>('nexum.route.includeThera', false);
  const [inclTurnur]    = useUserSetting<boolean>('nexum.route.includeTurnur', false);
  const [inclWormholes] = useUserSetting<boolean>('nexum.route.includeWormholes', false);
  const [inclAnsiblex]  = useUserSetting<boolean>('nexum.route.includeAnsiblex', false);
  const [avoidEol]      = useUserSetting<boolean>('nexum.route.avoidEol', false);
  const [avoided]       = useUserSetting<AvoidedSystem[]>(ROUTE_AVOID_KEY, []);
  const [dangerWeight]  = useUserSetting<number>(ROUTE_DANGER_WEIGHT_KEY, DANGER_WEIGHT_DEFAULT);
  const flagRevision = useScoutFlagRevision();
  const dangerTick = useDangerTick(routeMode === 'safer');
  const allScope = whScope === 'all';
  const wantWh   = inclWormholes && (allScope || !!activeMapId);
  const wantAnsi = inclAnsiblex  && (allScope || !!activeMapId);
  const chainRevision = useChainRevision(wantWh || wantAnsi);

  const avoid = (Array.isArray(avoided) ? avoided : [])
    .map((a) => a.id).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  const body: RouteOptionsBody = { mode: routeMode };
  if (routeMode === 'safer') body.dangerWeight = cleanDangerWeight(dangerWeight);
  if (inclThera)  body.includeThera = true;
  if (inclTurnur) body.includeTurnur = true;
  if (wantWh)     body.includeWormholes = true;
  if (wantAnsi)   body.includeAnsiblex = true;
  if (avoidEol && (inclThera || inclTurnur || wantWh)) body.avoidEol = true;
  if (avoid.length) body.avoid = avoid;
  if (wantWh || wantAnsi) {
    if (allScope) body.whScope = 'all';
    else if (activeMapId) body.mapId = activeMapId;
  }
  return { body, revision: `${flagRevision}|${chainRevision}|${dangerTick}` };
}
