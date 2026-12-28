import { describe, it, expect } from 'vitest';
import {
  totalBounds, stateAt, suggestNext, addPass, addObs, stepBack, shipSides, readyAt, readPlan,
  undoLastPass, clearShips, MAX_PASSES, calcRollerSide, passesFromLocalStack,
  POLARIZATION_MS, EMPTY_SHARED_PLAN, type SharedRollPlan, type RollShip,
} from './rollPlanner';
import { simulate, FLEETS, HOLES } from './rollSim';

const KT = 1_000_000; // kg in a kiloton
const iso = (ms: number) => new Date(ms).toISOString();

describe('totalBounds', () => {
  const T = 2000 * KT;
  it('starts at the listed ±10%', () => {
    expect(totalBounds(T, [])).toEqual({ lo: 1800 * KT, hi: 2200 * KT, conflict: false });
  });
  it('narrows from fresh then reduced', () => {
    // Fresh at 950 kt: R > 1900. Reduced at 1050: R <= 2100.
    const b = totalBounds(T, [
      { used: 950 * KT, state: 'fresh', at: iso(0) },
      { used: 1050 * KT, state: 'reduced', at: iso(1) },
    ]);
    expect(b.lo).toBe(1900 * KT);
    expect(b.hi).toBe(2100 * KT);
  });
  it('falls back to the listed range when the states disagree', () => {
    const b = totalBounds(T, [
      { used: 1500 * KT, state: 'fresh', at: iso(0) }, // R > 3000: impossible
    ]);
    expect(b.conflict).toBe(true);
    expect(b.lo).toBe(1800 * KT);
  });
  it('matches what a hole of a given total shows', () => {
    expect(stateAt(2000, 900)).toBe('fresh');
    expect(stateAt(2000, 1000)).toBe('reduced');
    expect(stateAt(2000, 1800)).toBe('crit');
    expect(stateAt(2000, 2000)).toBe('closed');
  });
});

describe('plan bookkeeping', () => {
  const ship: RollShip = { id: 'a', name: 'BS 1', coldKg: 100 * KT, hotKg: 200 * KT };
  const base: SharedRollPlan = { ships: [ship], passes: [], obs: [] };

  it('tracks sides and the polarization clock per direction', () => {
    let p = addPass(base, { shipId: 'a', hot: false, out: true, kg: 100 * KT, at: iso(1000), usedAfter: 100 * KT });
    expect(shipSides(p).get('a')).toBe('far');
    expect(readyAt(p, 'a')).toBe(0); // back: never flown back yet
    p = addPass(p, { shipId: 'a', hot: true, out: false, kg: 200 * KT, at: iso(2000), usedAfter: 300 * KT });
    expect(shipSides(p).get('a')).toBe('home');
    expect(readyAt(p, 'a')).toBe(1000 + POLARIZATION_MS); // out again: 5 min after the last out
  });

  it('steps back a state first, then the pass, taking its mass off', () => {
    let p = addPass(base, { shipId: 'a', hot: false, out: true, kg: 100 * KT, at: iso(1000), usedAfter: 100 * KT });
    p = addObs(p, 100 * KT, 'fresh', iso(1500));
    let r = stepBack(p);
    expect(r.kgOff).toBe(0);
    expect(r.plan.obs).toHaveLength(0);
    r = stepBack(r.plan);
    expect(r.kgOff).toBe(100 * KT);
    expect(r.plan.passes).toHaveLength(0);
  });

  it('counts other traffic as mass only: no ship moves, no clock starts', () => {
    let p = addPass(base, { shipId: 'a', hot: false, out: true, kg: 100 * KT, at: iso(1000), usedAfter: 100 * KT });
    p = addPass(p, { shipId: '', other: 'Frigate', hot: false, out: false, kg: 1.5 * KT, at: iso(2000), usedAfter: 101.5 * KT });
    expect(shipSides(p).get('a')).toBe('far');
    expect(shipSides(p).has('')).toBe(false);
    expect(readPlan(p).passes).toHaveLength(2);
    const r = stepBack(p);
    expect(r.kgOff).toBe(1.5 * KT);
    expect(shipSides(r.plan).get('a')).toBe('far');
  });

  it('drops ships lighter than any real hull', () => {
    const p = readPlan({ ships: [ship, { id: 't', name: 'x', coldKg: 1, hotKg: 1 }], passes: [], obs: [] });
    expect(p.ships.map((s) => s.id)).toEqual(['a']);
  });

  it('answers, without throwing, for the lightest fleet on the biggest hole', () => {
    const light: SharedRollPlan = { ships: [
      { id: 'l1', name: 'L1', coldKg: 100_000, hotKg: 110_000 },
      { id: 'l2', name: 'L2', coldKg: 120_000, hotKg: 130_000 },
    ], passes: [], obs: [] };
    const t0 = Date.now();
    const r = suggestNext(light, { totalMass: 5_000 * KT, maxJumpMass: 1_000 * KT, used: 0, now: 0 });
    expect(['pass', 'stop']).toContain(r.kind);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('keeps one state per mass', () => {
    let p = addObs(base, 100, 'fresh', iso(0));
    p = addObs(p, 100, 'reduced', iso(1));
    expect(p.obs).toEqual([{ used: 100, state: 'reduced', at: iso(1) }]);
  });

  it('reads a damaged plan safely', () => {
    expect(readPlan(null)).toEqual(EMPTY_SHARED_PLAN);
    const p = readPlan({ ships: [ship, { id: 1 }], passes: [{ id: 'x', shipId: 'zz' }], obs: [{ used: 1, state: 'boom', at: 'x' }] });
    expect(p.ships).toHaveLength(1);
    expect(p.passes).toHaveLength(0);
    expect(p.obs).toHaveLength(0);
  });
});

describe('suggestNext', () => {
  const ctx = { totalMass: 2000 * KT, maxJumpMass: 375 * KT, used: 0, now: 0 };
  it('asks for ships first', () => {
    expect(suggestNext(EMPTY_SHARED_PLAN, ctx).kind).toBe('noShips');
  });
  it('never sends a ship out on a pass that could close the hole', () => {
    const plan: SharedRollPlan = { ships: [{ id: 'a', name: 'A', coldKg: 200 * KT, hotKg: 300 * KT }], passes: [], obs: [] };
    const s = suggestNext(plan, { ...ctx, used: 1550 * KT });
    // 1550 + 300 = 1850 could close (R may be 1800); 1550 + 200 = 1750 can't.
    expect(s).toMatchObject({ kind: 'pass', out: true, hot: false });
  });
  it('stops when nothing is safe, and offers a finisher if there is one', () => {
    const a: RollShip = { id: 'a', name: 'A', coldKg: 200 * KT, hotKg: 300 * KT };
    const plan: SharedRollPlan = { ships: [a], passes: [], obs: [] };
    expect(suggestNext(plan, { ...ctx, used: 1700 * KT }).kind).toBe('stop');
    const withFinisher = { ...plan, ships: [a, { id: 'f', name: 'F', coldKg: 10 * KT, hotKg: 60 * KT, expendable: true }] };
    expect(suggestNext(withFinisher, { ...ctx, used: 1700 * KT })).toMatchObject({ kind: 'pass', shipId: 'f', finisher: true });
  });
  it('says closed once the hole was seen closed', () => {
    const plan: SharedRollPlan = { ships: [{ id: 'a', name: 'A', coldKg: 1, hotKg: 2 }], passes: [], obs: [{ used: 5, state: 'closed', at: iso(0) }] };
    expect(suggestNext(plan, { ...ctx, used: 5 }).kind).toBe('closed');
  });
});

// ── Simulated rolls ─────────────────────────────────────────────────────────
// As Hole Roller tests its planner: each roll draws the hole's real total at
// random within ±10%, follows the suggestions pass by pass, and reports to the
// planner only the state the hole shows. A roll that closes the hole with a
// roller on the far side is a strand, and fails the test.

// Each case simulates many rolls; on a slow CI machine one took ~6s.
describe('simulated rolls', { timeout: 30_000 }, () => {
  for (const [name, fleet] of Object.entries(FLEETS)) {
    for (const [total, maxJump] of HOLES) {
      // A hole the fleet can't fit through at all is skipped.
      if (!fleet.some((s) => s.coldKg <= maxJump * KT)) continue;
      it(`${name} through ${total}/${maxJump} kt never strands`, () => {
        const r = simulate(total, maxJump, fleet, 400, total + maxJump);
        expect(r.strands).toBe(0);
      });
    }
  }

  it('closes most big-hole rolls with a battleship fleet', () => {
    const r = simulate(2000, 375, FLEETS['battleship + Higgs'], 2000, 7);
    expect(r.strands).toBe(0);
    // Reported for tuning; a floor so a planner change that gives up early is caught.
    expect(r.closed / 2000).toBeGreaterThan(0.6);
  });
});


describe('pass history', () => {
  const at = '2026-12-28T10:00:00.000Z';
  const bs = { id: 'b', name: 'BS 1', coldKg: 1e8, hotKg: 2e8 };
  const calc = { id: 'c1', shipId: '', other: 'Battleship', roller: true, hot: true, out: true, kg: 2e8, at, usedAfter: 2e8 };

  it('Undo pass takes back the last pass and the states seen past it', () => {
    const plan = { ships: [], passes: [calc], obs: [{ used: 2e8, state: 'fresh' as const, at }] };
    const r = undoLastPass(plan);
    expect(r.kgOff).toBe(2e8);
    expect(r.pass).toEqual(calc);
    expect(r.plan.passes).toEqual([]);
    expect(r.plan.obs).toEqual([]);
    expect(undoLastPass(r.plan).kgOff).toBe(0);
  });

  it('Clear plan drops the ships but keeps their passes under the ship name', () => {
    const flown = { id: 'p1', shipId: 'b', hot: false, out: true, kg: 1e8, at, usedAfter: 1e8 };
    const plan = { ships: [bs], passes: [flown], obs: [{ used: 1e8, state: 'fresh' as const, at }] };
    const c = clearShips(plan);
    expect(c.ships).toEqual([]);
    expect(c.passes).toEqual([{ ...flown, shipId: '', other: 'BS 1', roller: true }]);
    expect(c.obs).toEqual(plan.obs);
    // It survives the trip through readPlan, so it's still there after a reload.
    expect(readPlan(c).passes).toHaveLength(1);
    expect(undoLastPass(readPlan(c)).kgOff).toBe(1e8);
  });

  it('keeps no more than the server holds, dropping the oldest history first', () => {
    const shipPass = { id: 's', shipId: 'b', hot: false, out: true, kg: 1, at, usedAfter: 1 };
    let plan: SharedRollPlan = { ships: [bs], passes: [shipPass], obs: [] };
    for (let i = 0; i < MAX_PASSES + 5; i++) plan = addPass(plan, { ...calc, id: `x${i}` });
    expect(plan.passes).toHaveLength(MAX_PASSES);
    expect(plan.passes[0]).toEqual(shipPass);
    expect(plan.passes[plan.passes.length - 1].id).toBe(`x${MAX_PASSES + 4}`);
  });
});

describe('calculator roller side', () => {
  const at = '2026-12-28T10:00:00.000Z';
  const pass = (by: number, out: boolean, kg = 1e8) =>
    ({ id: `${by}${out}${Math.random()}`, shipId: '', other: 'Battleship', roller: true, by, hot: false, out, kg, at, usedAfter: kg });

  it("comes from the pilot's own last calculator pass", () => {
    const plan = { ships: [], passes: [pass(1, true), pass(2, true), pass(1, false), pass(2, false), pass(2, true)], obs: [] };
    expect(calcRollerSide(plan, 1)).toBe('home');
    expect(calcRollerSide(plan, 2)).toBe('far');
    expect(calcRollerSide(plan, 3)).toBe('home');
    expect(calcRollerSide(plan, undefined)).toBe('home');
  });

  it('goes back when anyone takes the pass back', () => {
    const plan = { ships: [], passes: [pass(1, true)], obs: [] };
    expect(calcRollerSide(plan, 1)).toBe('far');
    expect(calcRollerSide(undoLastPass(plan).plan, 1)).toBe('home');
  });
});

describe('old browser undo history', () => {
  const o = { name: 'Battleship', coldKg: 1e8, hotKg: 2e8, by: 7, side: 'home' as const, massUsed: 5e8, at: '2026-12-28T10:00:00.000Z' };

  it('becomes calculator passes, oldest first, ending on the side the roller is on', () => {
    const p = passesFromLocalStack(EMPTY_SHARED_PLAN, [2e8, 1e8], o)!;
    expect(p.passes.map((x) => [x.kg, x.hot, x.out, x.usedAfter, x.by])).toEqual([
      [2e8, true, true, 4e8, 7],
      [1e8, false, false, 5e8, 7],
    ]);
    expect(calcRollerSide(p, 7)).toBe('home');
    expect(undoLastPass(p).kgOff).toBe(1e8);
  });

  it("goes before the plan's own passes", () => {
    const later = { id: 'l', shipId: '', other: 'Dread', hot: false, out: false, kg: 1e8, at: o.at, usedAfter: 5e8 };
    const p = passesFromLocalStack({ ships: [], passes: [later], obs: [] }, [1e8], o)!;
    expect(p.passes.map((x) => x.usedAfter)).toEqual([4e8, 5e8]);
  });

  it("is dropped when it can't fit under the mass through", () => {
    expect(passesFromLocalStack(EMPTY_SHARED_PLAN, [6e8], o)).toBeNull();
    expect(passesFromLocalStack(EMPTY_SHARED_PLAN, [], o)).toBeNull();
  });
});
