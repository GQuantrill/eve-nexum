// The shared roll plan on a connection (map_connections.roll_plan): the fleet
// rolling the hole, the passes flown and the states the hole showed. Written
// by any editor of the map and sent to everyone viewing it, so it is rebuilt
// here field by field from what the client sent -- nothing else is kept, and
// every list and string is capped so one client can't bloat the map payload.
// The planner itself runs in the browser (web/src/utils/rollPlanner.ts).

const MAX_SHIPS  = 12;
const MAX_PASSES = 300;
const MAX_OBS    = 300;
const MAX_KG     = 1e10; // 10 million tonnes: far past any hole
// The lightest ship that may roll: a capsule is ~32,000 kg, a shuttle over
// 1,000,000. Ships far lighter than any real hull would make the planner's
// search endless, so they are dropped.
export const MIN_SHIP_KG = 100_000;
const STATES = new Set(['fresh', 'reduced', 'crit', 'closed']);

export interface RollPlanShip { id: string; name: string; coldKg: number; hotKg: number; expendable?: boolean }
// A pass with `other` set is traffic that isn't one of the plan's ships (shipId '').
// `roller` marks one flown with the rolling calculator's pass buttons: `other`
// is the roller's name and its heat and direction are kept.
// `by` is the character who flew a calculator pass (their roller's side comes from it).
export interface RollPlanPass { id: string; shipId: string; other?: string; roller?: boolean; by?: number; hot: boolean; out: boolean; kg: number; at: string; usedAfter: number }
export interface RollPlanObs  { used: number; state: string; at: string }
// rev counts saves, so a save made from an out-of-date copy can be refused
// (the route checks it against the stored plan).
export interface RollPlan     { ships: RollPlanShip[]; passes: RollPlanPass[]; obs: RollPlanObs[]; rev: number }

const MAX_REV = 1e9;

/** The save count of a stored or sent plan: 0 for none. */
export function rollPlanRev(raw: unknown): number {
  const v = (raw as { rev?: unknown } | null)?.rev;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_REV ? v : 0;
}

const str = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;
const kg = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_KG ? Math.round(v) : null;
const time = (v: unknown): string | null =>
  typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null;

/**
 * A clean copy of a roll plan, or null to clear it (null, or a plan with
 * nothing in it and no saves counted). Throws on anything that isn't a plan at all, so the route
 * can answer 400; bad entries inside a plan are dropped rather than refused.
 */
export function sanitizeRollPlan(raw: unknown): RollPlan | null {
  if (raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid rollPlan');
  const r = raw as Record<string, unknown>;
  for (const k of ['ships', 'passes', 'obs']) {
    if (r[k] !== undefined && !Array.isArray(r[k])) throw new Error('invalid rollPlan');
  }
  if (((r.ships as unknown[]) ?? []).length > MAX_SHIPS
    || ((r.passes as unknown[]) ?? []).length > MAX_PASSES
    || ((r.obs as unknown[]) ?? []).length > MAX_OBS) throw new Error('rollPlan too large');

  const ships: RollPlanShip[] = [];
  for (const s of (r.ships as unknown[]) ?? []) {
    if (!s || typeof s !== 'object') continue;
    const o = s as Record<string, unknown>;
    const id = str(o.id, 40), name = str(o.name, 40), cold = kg(o.coldKg), hot = kg(o.hotKg);
    if (!id || !name || cold == null || hot == null || ships.some((x) => x.id === id)) continue;
    if (cold < MIN_SHIP_KG || hot < MIN_SHIP_KG) continue;
    ships.push({ id, name, coldKg: cold, hotKg: hot, ...(o.expendable === true ? { expendable: true } : {}) });
  }
  const ids = new Set(ships.map((s) => s.id));

  const passes: RollPlanPass[] = [];
  for (const p of (r.passes as unknown[]) ?? []) {
    if (!p || typeof p !== 'object') continue;
    const o = p as Record<string, unknown>;
    const id = str(o.id, 40), m = kg(o.kg), after = kg(o.usedAfter), at = time(o.at);
    if (!id || m == null || after == null || !at) continue;
    const other = str(o.other, 40);
    if (other) {
      if (o.roller === true && typeof o.hot === 'boolean' && typeof o.out === 'boolean') {
        const by = typeof o.by === 'number' && Number.isSafeInteger(o.by) && o.by > 0 ? o.by : undefined;
        passes.push({ id, shipId: '', other, roller: true, ...(by ? { by } : {}), hot: o.hot, out: o.out, kg: m, at, usedAfter: after });
      } else {
        passes.push({ id, shipId: '', other, hot: false, out: false, kg: m, at, usedAfter: after });
      }
      continue;
    }
    const shipId = str(o.shipId, 40);
    if (!shipId || !ids.has(shipId)) continue;
    if (typeof o.hot !== 'boolean' || typeof o.out !== 'boolean') continue;
    passes.push({ id, shipId, hot: o.hot, out: o.out, kg: m, at, usedAfter: after });
  }

  const obs: RollPlanObs[] = [];
  for (const x of (r.obs as unknown[]) ?? []) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const used = kg(o.used), at = time(o.at);
    if (used == null || !at || typeof o.state !== 'string' || !STATES.has(o.state)) continue;
    obs.push({ used, state: o.state, at });
  }

  const rev = rollPlanRev(r);
  if (!ships.length && !passes.length && !obs.length && !rev) return null;
  return { ships, passes, obs, rev };
}
