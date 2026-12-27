// Simulated rolls for the planner's tests (rollPlanner.test.ts): each roll
// draws the hole's real total at random within ±10%, follows the suggestions
// pass by pass, and tells the planner only the state the hole shows. A roll
// that closes the hole with a roller on the far side is a strand. Test-only.

import { stateAt, suggestNext, addPass, addObs, shipSides, type SharedRollPlan, type RollShip } from './rollPlanner';

const KT = 1_000_000;
const iso = (ms: number) => new Date(ms).toISOString();

// A small deterministic random source so a failure reproduces.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Outcome { closed: number; stopped: number; strands: number; finisherLost: number; passes: number }

export function simulate(totalKt: number, maxJumpKt: number, ships: RollShip[], runs: number, seed = 1): Outcome {
  const rand = rng(seed);
  const o: Outcome = { closed: 0, stopped: 0, strands: 0, finisherLost: 0, passes: 0 };
  const T = totalKt * KT;
  for (let run = 0; run < runs; run++) {
    const R = T * (0.9 + 0.2 * rand());
    let plan: SharedRollPlan = { ships, passes: [], obs: [] };
    let used = 0;
    let now = 0;
    for (let step = 0; step < 400; step++) {
      const s = suggestNext(plan, { totalMass: T, maxJumpMass: maxJumpKt * KT, used, now });
      if (s.kind === 'stop') { o.stopped++; break; }
      if (s.kind !== 'pass') throw new Error(`unexpected ${s.kind} at ${used} of ${R}`);
      now = Math.max(now + 30_000, s.readyAt);
      used += s.kg;
      o.passes++;
      plan = addPass(plan, { shipId: s.shipId, hot: s.hot, out: s.out, kg: s.kg, at: iso(now), usedAfter: used });
      if (used >= R) {
        const sides = shipSides(plan);
        const left = ships.filter((sh) => sides.get(sh.id) === 'far');
        if (left.some((sh) => !sh.expendable)) o.strands++;
        else if (left.length) o.finisherLost++;
        else o.closed++;
        break;
      }
      plan = addObs(plan, used, stateAt(R, used), iso(now));
    }
  }
  return o;
}

export const ship = (id: string, coldKt: number, hotKt: number, expendable = false): RollShip =>
  ({ id, name: id, coldKg: coldKt * KT, hotKg: hotKt * KT, expendable });

// Hole sizes (total / max jump, kt) as the common statics and k-space holes.
export const HOLES: Array<[number, number]> = [[750, 375], [1000, 375], [2000, 375], [3000, 375], [5000, 375], [1000, 62], [500, 62]];
export const FLEETS: Record<string, RollShip[]> = {
  'one battleship': [ship('bs', 100, 200)],
  'battleship + Higgs': [ship('bsh', 200, 300)],
  'two battleships': [ship('a', 100, 200), ship('b', 100, 200)],
  'Higgs battleship and a HIC': [ship('bsh', 200, 300), ship('hic', 15, 22)],
  'battleship + Higgs with a finisher': [ship('bsh', 200, 300), ship('fin', 10, 60, true)],
  'cruisers': [ship('c1', 12, 60), ship('c2', 12, 60)],
};

