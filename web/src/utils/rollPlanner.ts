// The shared roll plan and its planner.
//
// A hole's REAL total mass R is somewhere in ±10% of the listed total T, and
// nobody can see it. What pilots can see is the hole's state after each pass:
//
//   fresh    more than half left         R > 2u
//   reduced  half or less, over a tenth  u/0.9 < R <= 2u
//   crit     a tenth or less             u < R <= u/0.9
//   closed                               R <= u
//
// (u = mass through so far). Every state seen narrows the range R can be in,
// and the narrower it is, the more mass can safely go through.
//
// The planner suggests the next pass under one hard rule: no pass that could
// close the hole may leave a ship on the far side. It sends one ship out at a
// time, and only on a pass that cannot close the hole (u + mass below the
// least R can be), so the hole can only ever close on a ship's way home. A
// ship marked "can be left behind" (the crit finisher) is the one exception.
// Which ship, and hot or cold, is chosen by looking a few round trips ahead
// for the best chance of the hole closing with everyone home.
// utils/rollPlanner.test.ts rolls thousands of simulated holes to hold it to
// that: any roll that strands a ship fails the test.
//
// The plan lives on the connection (map_connections.roll_plan), so everyone
// rolling sees the same ships, passes and states, live.

export const VARIANCE = 0.1;
/** EVE lets a ship through the same hole once each way in five minutes. */
export const POLARIZATION_MS = 5 * 60_000;

export type HoleState = 'fresh' | 'reduced' | 'crit' | 'closed';

export interface RollShip {
  id: string;
  name: string;
  coldKg: number;
  hotKg: number;
  /** Crit finisher: may be sent on a pass that could close the hole with it
   *  on the far side. */
  expendable?: boolean;
}

export interface FlownPass {
  id: string;
  /** '' for other traffic (see `other`). */
  shipId: string;
  /** Another ship through the hole, not one of the plan's rollers ("Frigate"):
   *  it adds mass, nothing else. */
  other?: string;
  /** Flown with the rolling calculator's pass buttons: `other` is the roller's
   *  name, and `hot` and `out` are real. */
  roller?: boolean;
  /** The character who flew it with the calculator: their roller's side
   *  comes from their own passes. */
  by?: number;
  hot: boolean;
  /** Home to far side. */
  out: boolean;
  kg: number;
  /** ISO time it was flown (polarization). */
  at: string;
  /** Mass through once it was flown. */
  usedAfter: number;
}

export interface HoleObs { used: number; state: HoleState; at: string }

export interface SharedRollPlan {
  ships: RollShip[];
  passes: FlownPass[];
  obs: HoleObs[];
  /** Saves so far. The server only takes a save made from the latest one. */
  rev?: number;
}

export const EMPTY_SHARED_PLAN: SharedRollPlan = { ships: [], passes: [], obs: [] };

/** The plan as the next save: the one after `current`'s. */
export function nextSave(plan: SharedRollPlan, current: SharedRollPlan): SharedRollPlan {
  return { ships: plan.ships, passes: plan.passes, obs: plan.obs, rev: (current.rev ?? 0) + 1 };
}

/** Bring whatever the server or an older client sent into shape. */
export function readPlan(raw: unknown): SharedRollPlan {
  if (!raw || typeof raw !== 'object') return EMPTY_SHARED_PLAN;
  const r = raw as Partial<SharedRollPlan>;
  const num = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const ships = (Array.isArray(r.ships) ? r.ships : []).filter((s): s is RollShip =>
    !!s && typeof s.id === 'string' && typeof s.name === 'string' && num(s.coldKg) && num(s.hotKg)
    && s.coldKg >= MIN_SHIP_KG && s.hotKg >= MIN_SHIP_KG);
  const ids = new Set(ships.map((s) => s.id));
  const passes = (Array.isArray(r.passes) ? r.passes : []).filter((p): p is FlownPass =>
    !!p && typeof p.id === 'string' && (ids.has(p.shipId) || (typeof p.other === 'string' && !!p.other))
    && num(p.kg) && num(p.usedAfter)
    && typeof p.at === 'string' && typeof p.out === 'boolean');
  const STATES = new Set(['fresh', 'reduced', 'crit', 'closed']);
  const obs = (Array.isArray(r.obs) ? r.obs : []).filter((o): o is HoleObs =>
    !!o && num(o.used) && STATES.has(o.state as string) && typeof o.at === 'string');
  const rev = typeof r.rev === 'number' && Number.isInteger(r.rev) && r.rev > 0 ? r.rev : 0;
  return { ships, passes, obs, ...(rev ? { rev } : {}) };
}

// ── What the hole's states say about its real total ──────────────────────────

/** The state a hole of real total R shows with u through it. */
export function stateAt(R: number, u: number): HoleState {
  if (R <= u) return 'closed';
  if (R <= u / 0.9) return 'crit';
  if (R <= 2 * u) return 'reduced';
  return 'fresh';
}

/** The real totals that show `state` with u through: R in (lo, hi]. */
export function stateRange(state: HoleState, u: number): { lo: number; hi: number } {
  switch (state) {
    case 'fresh':   return { lo: 2 * u, hi: Infinity };
    case 'reduced': return { lo: u / 0.9, hi: 2 * u };
    case 'crit':    return { lo: u, hi: u / 0.9 };
    case 'closed':  return { lo: -Infinity, hi: u };
  }
}

export interface Bounds {
  /** The real total is more than this ... */
  lo: number;
  /** ... and at most this. */
  hi: number;
  /** The states seen can't all be true (mass went through that nobody
   *  counted, or a mis-tap); the listed ±10% is used instead. */
  conflict: boolean;
}

export function totalBounds(totalMass: number, obs: HoleObs[]): Bounds {
  const prior = { lo: totalMass * (1 - VARIANCE), hi: totalMass * (1 + VARIANCE) };
  let { lo, hi } = prior;
  for (const o of obs) {
    const r = stateRange(o.state, o.used);
    lo = Math.max(lo, r.lo);
    hi = Math.min(hi, r.hi);
  }
  if (lo >= hi) return { ...prior, conflict: true };
  return { lo, hi, conflict: false };
}

// ── Sides and polarization ───────────────────────────────────────────────────

export type Side = 'home' | 'far';

export function shipSides(plan: SharedRollPlan): Map<string, Side> {
  const out = new Map<string, Side>(plan.ships.map((s) => [s.id, 'home']));
  for (const p of plan.passes) if (!p.other) out.set(p.shipId, p.out ? 'far' : 'home');
  return out;
}

/** When a ship may next go the way it would go next (out from home, back from
 *  the far side). 0: now. */
export function readyAt(plan: SharedRollPlan, shipId: string): number {
  const side = shipSides(plan).get(shipId) ?? 'home';
  const wantOut = side === 'home';
  for (let i = plan.passes.length - 1; i >= 0; i--) {
    const p = plan.passes[i];
    if (!p.other && p.shipId === shipId && p.out === wantOut) return Date.parse(p.at) + POLARIZATION_MS;
  }
  return 0;
}

// ── The planner ──────────────────────────────────────────────────────────────

export interface PlanContext {
  totalMass: number;
  maxJumpMass: number;
  /** Mass through the hole now (the connection's mass used). */
  used: number;
  now: number;
}

export type Suggestion =
  | { kind: 'pass'; shipId: string; hot: boolean; out: boolean; kg: number;
      /** The chance the hole closes on this pass, 0..1. */
      closeChance: number; finisher: boolean; readyAt: number }
  /** Nothing left that is safe for the rollers: the hole stays open. */
  | { kind: 'stop' }
  /** Everything says the hole has closed. */
  | { kind: 'closed'; stranded: string[] }
  /** The mass through is past anything the hole could hold: it should be gone. */
  | { kind: 'check' }
  | { kind: 'noShips' };

/** The search runs to the end of the roll (mass only ever goes up, so it
 *  ends), memoised on the position. A fleet with many different ships can
 *  make that big; past this many positions it falls back to looking
 *  SHORT_DEPTH round trips ahead, and values a position with a safe pass
 *  still to come at LEAF. */
const BUDGET = 60_000;
const SHORT_DEPTH = 3;
const LEAF = 0.8;
const KG = 1000; // memo keys round to a tonne

interface MassType { coldKg: number; hotKg: number }

/** The real total's chance of being at or under x, for R uniform in (lo, hi]. */
function pAtMost(x: number, lo: number, hi: number): number {
  if (x <= lo) return 0;
  if (x >= hi) return 1;
  return (x - lo) / (hi - lo);
}

/** The states the hole could show with u through, each with its chance and
 *  the narrower range it leaves. Open states only (R > u). */
function openBands(u: number, lo: number, hi: number): Array<{ p: number; lo: number; hi: number }> {
  const out: Array<{ p: number; lo: number; hi: number }> = [];
  const span = hi - lo;
  for (const s of ['crit', 'reduced', 'fresh'] as const) {
    const r = stateRange(s, u);
    const a = Math.max(lo, r.lo, u);
    const b = Math.min(hi, r.hi);
    if (b > a) out.push({ p: (b - a) / span, lo: a, hi: b });
  }
  return out;
}

class OverBudget extends Error {}

/** The lightest ship the planner takes (the server drops lighter ones too):
 *  far lighter than any real hull would make its search endless. */
export const MIN_SHIP_KG = 100_000;
/** Deepest the search goes, in passes home, before it counts as too big:
 *  well inside the browser's call stack. */
const MAX_LEVEL = 400;

class Search {
  private memo = new Map<string, number>();
  private nodes = 0;
  private level = 0;
  private types: MassType[];
  private maxJump: number;
  private depth: number;
  private limit: number;
  /** depth: round trips to look ahead, Infinity for the whole roll. */
  constructor(types: MassType[], maxJump: number, depth: number, limit = BUDGET) {
    this.types = types;
    this.maxJump = maxJump;
    this.depth = depth;
    this.limit = limit;
  }

  private masses(t: MassType): number[] {
    return [t.hotKg, t.coldKg].filter((m, i, a) => m > 0 && m <= this.maxJump && a.indexOf(m) === i);
  }

  /** Everyone home: the best chance of closing with everyone home. */
  home(u: number, lo: number, hi: number, depth: number): number {
    const key = `${Math.round(u / KG)}|${Math.round(lo / KG)}|${Math.round(hi / KG)}${depth === Infinity ? '' : `|${depth}`}`;
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;
    if (++this.nodes > this.limit || this.level >= MAX_LEVEL) throw new OverBudget();
    this.level++;
    let best = 0;
    try {
      for (const t of this.types) {
        for (const a of this.masses(t)) {
          if (u + a >= lo) continue;                 // could close with the ship out
          if (depth <= 0) { best = Math.max(best, LEAF); continue; }
          best = Math.max(best, this.out(u, lo, hi, t, a, depth));
        }
      }
    } finally {
      this.level--;
    }
    this.memo.set(key, best);
    return best;
  }

  /** One ship of type t out: bring it home the better way. */
  far(u: number, lo: number, hi: number, t: MassType, depth: number): number {
    let best = 0;
    for (const b of this.masses(t)) best = Math.max(best, this.back(u, lo, hi, b, depth));
    return best;
  }

  /** Bringing a ship home with mass b: it may close the hole (everyone is home). */
  back(u: number, lo: number, hi: number, b: number, depth: number): number {
    const pClose = pAtMost(u + b, lo, hi);
    let v = pClose;
    if (pClose < 1) {
      const lo2 = Math.max(lo, u + b);
      for (const band of openBands(u + b, lo2, hi)) {
        v += (1 - pClose) * band.p * this.home(u + b, band.lo, band.hi, depth - 1);
      }
    }
    return v;
  }

  /** Sending a ship of type t out with mass a (a pass that can't close it). */
  out(u: number, lo: number, hi: number, t: MassType, a: number, depth: number): number {
    let v = 0;
    for (const b of openBands(u + a, lo, hi)) v += b.p * this.far(u + a, b.lo, b.hi, t, depth);
    return v;
  }

  get fullDepth(): number { return this.depth; }
}

/** Searches kept between calls, by fleet and hole: the memo is keyed on
 *  absolute positions, so the next pass's suggestion reuses the last one's work. */
const searches = new Map<string, Search>();
/** Fleets and holes too big to search to the end: not tried again. */
const tooBig = new Set<string>();
/** Over budget, or out of call stack. */
const tooMuch = (e: unknown) => e instanceof OverBudget || e instanceof RangeError;

function withSearch<T>(types: MassType[], maxJump: number, run: (s: Search) => T): T {
  const key = `${maxJump}|${types.map((t) => `${t.coldKg}/${t.hotKg}`).sort().join(',')}`;
  const cached = searches.get(key);
  if (cached) {
    try { return run(cached); } catch (e) { if (!tooMuch(e)) throw e; }
  } else if (!tooBig.has(key)) {
    const full = new Search(types, maxJump, Infinity);
    try {
      const r = run(full);
      if (searches.size >= 8) searches.delete(searches.keys().next().value as string);
      searches.set(key, full);
      return r;
    } catch (e) {
      if (!tooMuch(e)) throw e;
      if (tooBig.size >= 64) tooBig.clear();
      tooBig.add(key);
    }
  }
  // Too big to search to the end: look a few round trips ahead instead. If
  // even that is too much, the caller says stop (see suggestNext).
  return run(new Search(types, maxJump, SHORT_DEPTH, BUDGET * 4));
}

const EPS = 1e-9;

export function suggestNext(plan: SharedRollPlan, ctx: PlanContext): Suggestion {
  // Never throw while drawing the panel: a plan too big to work out is a stop.
  try {
    return suggest(plan, ctx);
  } catch (e) {
    if (tooMuch(e)) return { kind: 'stop' };
    throw e;
  }
}

function suggest(plan: SharedRollPlan, ctx: PlanContext): Suggestion {
  const { totalMass, maxJumpMass, used, now } = ctx;
  if (!plan.ships.length) return { kind: 'noShips' };
  const sides = shipSides(plan);
  const lastObs = plan.obs[plan.obs.length - 1];
  if (lastObs?.state === 'closed' && lastObs.used >= used) {
    return { kind: 'closed', stranded: plan.ships.filter((s) => sides.get(s.id) === 'far').map((s) => s.id) };
  }
  const { lo, hi } = totalBounds(totalMass, plan.obs);
  if (used >= hi) return { kind: 'check' };

  const fits = (m: number) => m > 0 && m <= maxJumpMass;
  const pass = (s: RollShip, hot: boolean, out: boolean, finisher = false): Suggestion => {
    const kg = hot ? s.hotKg : s.coldKg;
    return { kind: 'pass', shipId: s.id, hot, out, kg, closeChance: pAtMost(used + kg, lo, hi), finisher, readyAt: readyAt(plan, s.id) };
  };
  const rollers = plan.ships.filter((s) => !s.expendable);
  const farRollers = rollers.filter((s) => sides.get(s.id) === 'far');
  const types: MassType[] = [];
  for (const s of rollers) if (!types.some((t) => t.coldKg === s.coldKg && t.hotKg === s.hotKg)) types.push(s);

  // A roller is out: bring one home. With several out (passes flown by hand),
  // all but the last must come home without any chance of closing.
  if (farRollers.length) {
    if (farRollers.length > 1) {
      const order = [...farRollers].sort((a, b) => a.coldKg - b.coldKg);
      for (const s of order) {
        for (const hot of [true, false]) {
          const kg = hot ? s.hotKg : s.coldKg;
          if (fits(kg) && used + kg < lo) return pass(s, hot, false);
        }
      }
      // Nothing is safe any more: the lightest home cold, and say so.
      return pass(order[0], false, false);
    }
    const s = farRollers[0];
    let best: { hot: boolean; v: number; kg: number } | null = null;
    for (const hot of [true, false]) {
      const kg = hot ? s.hotKg : s.coldKg;
      if (!fits(kg)) continue;
      const v = withSearch(types, maxJumpMass, (search) => search.back(used, lo, hi, kg, search.fullDepth));
      if (!best || v > best.v + EPS || (Math.abs(v - best.v) <= EPS && kg > best.kg)) best = { hot, v, kg };
    }
    return pass(s, best?.hot ?? false, false);
  }

  // A finisher that is out comes home (it may close the hole: everyone else is in).
  const farFinisher = plan.ships.find((s) => s.expendable && sides.get(s.id) === 'far');
  if (farFinisher) return pass(farFinisher, fits(farFinisher.hotKg), false, true);

  // Everyone home: send the best ship out on a pass that can't close the hole.
  let best: { s: RollShip; hot: boolean; v: number; kg: number; ready: number } | null = null;
  for (const s of rollers) {
    for (const hot of [true, false]) {
      const kg = hot ? s.hotKg : s.coldKg;
      if (!fits(kg) || used + kg >= lo) continue;
      const v = withSearch(types, maxJumpMass, (search) => search.out(used, lo, hi, s, kg, search.fullDepth));
      const ready = readyAt(plan, s.id);
      const better = !best
        || v > best.v + EPS
        || (Math.abs(v - best.v) <= EPS && (
          // Same value: a ship that can go now, then the heavier pass.
          (ready <= now) !== (best.ready <= now) ? ready <= now
            : kg !== best.kg ? kg > best.kg
              : ready < best.ready));
      if (better) best = { s, hot, v, kg, ready };
    }
  }
  if (best && best.v > 0) return pass(best.s, best.hot, true);

  // No safe pass: a finisher, if the fleet has one.
  const finisher = plan.ships.find((s) => s.expendable && (fits(s.hotKg) || fits(s.coldKg)));
  if (finisher) return pass(finisher, fits(finisher.hotKg), true, true);
  return { kind: 'stop' };
}

// ── Recording what happened ──────────────────────────────────────────────────

/** Passes the server keeps (services/rollPlan.ts MAX_PASSES). */
export const MAX_PASSES = 300;

/** Flying a pass: it goes on the end of the plan. Every pass through the hole
 *  is recorded here, from the plan, the calculator or other traffic, so any
 *  of them can be taken back later, from any device. Past MAX_PASSES the
 *  oldest history pass (not one of the plan's ships) makes room. */
export function addPass(plan: SharedRollPlan, p: Omit<FlownPass, 'id'> & { id?: string }): SharedRollPlan {
  const id = p.id ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  let passes = plan.passes;
  if (passes.length >= MAX_PASSES) {
    const i = passes.findIndex((x) => !!x.other);
    passes = i >= 0 ? [...passes.slice(0, i), ...passes.slice(i + 1)] : passes.slice(1);
  }
  return { ...plan, passes: [...passes, { ...p, id }] };
}

/** "Undo pass": the last pass is taken back, with any state seen past the
 *  mass before it. Returns the plan, the mass to take off and the pass. */
export function undoLastPass(plan: SharedRollPlan): { plan: SharedRollPlan; kgOff: number; pass?: FlownPass } {
  const last = plan.passes[plan.passes.length - 1];
  if (!last) return { plan, kgOff: 0 };
  const before = last.usedAfter - last.kg;
  return {
    plan: { ...plan, passes: plan.passes.slice(0, -1), obs: plan.obs.filter((o) => o.used <= before) },
    kgOff: last.kg,
    pass: last,
  };
}

/** Which side a pilot's calculator roller is on: worked out from their own
 *  calculator passes, so it follows an undo made by anyone, anywhere. */
export function calcRollerSide(plan: SharedRollPlan, by: number | undefined): Side {
  if (by == null) return 'home';
  for (let i = plan.passes.length - 1; i >= 0; i--) {
    const p = plan.passes[i];
    if (p.roller && p.by === by) return p.out ? 'far' : 'home';
  }
  return 'home';
}

/** Undo history kept in the browser before passes were shared (a list of the
 *  masses flown with the calculator, oldest first), as passes. They go before
 *  the plan's own passes; null if they can't fit under the mass through. The
 *  roller ended up on `side`, so the directions are worked out backwards. */
export function passesFromLocalStack(
  plan: SharedRollPlan, stack: number[],
  o: { name: string; hotKg: number; coldKg: number; by: number; side: Side; massUsed: number; at: string },
): SharedRollPlan | null {
  const kgs = stack.filter((k) => Number.isFinite(k) && k > 0);
  if (!kgs.length) return null;
  const first = plan.passes[0];
  const base = first ? first.usedAfter - first.kg : o.massUsed;
  const total = kgs.reduce((a, b) => a + b, 0);
  if (total > base + 1) return null;
  let used = base - total;
  // After the last one the roller is on `side`; each pass flips it.
  let outLast = o.side === 'far';
  const outs: boolean[] = [];
  for (let i = kgs.length - 1; i >= 0; i--) { outs[i] = outLast; outLast = !outLast; }
  const passes: FlownPass[] = kgs.map((kg, i) => {
    used += kg;
    return {
      id: `local${i}${Math.random().toString(36).slice(2, 6)}`, shipId: '', other: o.name.slice(0, 40) || '?',
      roller: true, by: o.by, hot: kg === o.hotKg && o.hotKg !== o.coldKg, out: outs[i], kg, at: o.at, usedAfter: used,
    };
  });
  return { ...plan, passes: [...passes, ...plan.passes].slice(-MAX_PASSES) };
}

/** "Clear plan": the ships go, the history stays. Their passes are kept under
 *  the ship's name, so they still add up to the mass through and can still be
 *  taken back. */
export function clearShips(plan: SharedRollPlan): SharedRollPlan {
  const names = new Map(plan.ships.map((s) => [s.id, s.name]));
  const passes = plan.passes.map((p) => (p.other ? p : { ...p, shipId: '', other: names.get(p.shipId) ?? '?', roller: true }));
  return { ...plan, ships: [], passes };
}

/** What the hole shows now, with `used` through it. One state per mass:
 *  a second tap at the same mass replaces the first (a corrected mis-tap). */
export function addObs(plan: SharedRollPlan, used: number, state: HoleState, at: string): SharedRollPlan {
  const obs = plan.obs.filter((o) => o.used !== used);
  return { ...plan, obs: [...obs, { used, state, at }] };
}

/** States seen at more mass than is through now no longer apply. */
export function pruneObs(plan: SharedRollPlan, used: number): SharedRollPlan {
  const obs = plan.obs.filter((o) => o.used <= used);
  return obs.length === plan.obs.length ? plan : { ...plan, obs };
}

/** "Back a step": the last thing recorded, a state or a pass, is taken back.
 *  Returns the plan and the mass to take off the connection (0 for a state). */
export function stepBack(plan: SharedRollPlan): { plan: SharedRollPlan; kgOff: number } {
  const lastPass = plan.passes[plan.passes.length - 1];
  const lastObs = plan.obs[plan.obs.length - 1];
  if (lastObs && (!lastPass || Date.parse(lastObs.at) >= Date.parse(lastPass.at))) {
    return { plan: { ...plan, obs: plan.obs.slice(0, -1) }, kgOff: 0 };
  }
  if (!lastPass) return { plan, kgOff: 0 };
  const passes = plan.passes.slice(0, -1);
  const before = lastPass.usedAfter - lastPass.kg;
  return { plan: { ...plan, passes, obs: plan.obs.filter((o) => o.used <= before) }, kgOff: lastPass.kg };
}
