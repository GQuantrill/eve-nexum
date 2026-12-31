import { describe, it, expect } from 'vitest';
import { fleetLoad, hopVerdict, planTransit, type HoleSpec, type FleetShip } from './fleetTransit';
import { fitMass, type ShipMassTable } from './fitMass';
import { linkPasses } from './chainReach';
import type { MapConnection } from '../types';

// The fleet check and the ship view on CCP's own numbers (the SDE, as
// GET /api/wormholes/types and /api/wormholes/ship-masses serve them), not
// round test values: hull and module masses, and real hole types.

const SHIPS: ShipMassTable = {
  ships: {
    Sabre: 1_285_000, Stratios: 9_350_000, Tengu: 14_400_000, Nestor: 20_000_000,
    Raven: 99_300_000, Dominix: 100_250_000, Orca: 150_000_000, Bowhead: 400_000_000,
    Rorqual: 800_000_000, Charon: 960_000_000, Revelation: 1_290_000_000, Avatar: 2_400_000_000,
  },
  mods: {
    '10MN Afterburner II': { add: 5_000_000, prop: true },
    '100MN Afterburner II': { add: 50_000_000, prop: true },
    '500MN Microwarpdrive II': { add: 50_000_000, prop: true },
    'Large Higgs Anchor I': { pct: 100 },
  },
  aliases: {},
};

const SPECS: Record<string, HoleSpec> = {
  A009: { totalMass: 3_000_000_000, maxJumpMass: 5_000_000 },     // frigate hole
  H121: { totalMass: 500_000_000, maxJumpMass: 62_000_000 },      // C1 -> C1
  N110: { totalMass: 1_000_000_000, maxJumpMass: 62_000_000 },    // C1 -> HS
  B274: { totalMass: 2_000_000_000, maxJumpMass: 375_000_000 },   // C2 -> HS
  D845: { totalMass: 5_000_000_000, maxJumpMass: 375_000_000 },   // C3 -> HS
  C729: { totalMass: 1_000_000_000, maxJumpMass: 410_000_000 },
  A641: { totalMass: 2_000_000_000, maxJumpMass: 1_000_000_000 }, // freighter hole
  C140: { totalMass: 3_300_000_000, maxJumpMass: 2_000_000_000 }, // capital hole
};
const specOf = (code: string) => SPECS[code];

const SIZE: Record<string, MapConnection['size']> = {
  A009: 'small', H121: 'medium', N110: 'medium', B274: 'large', D845: 'large', C729: 'large', A641: 'xl', C140: 'xl',
};
const hole = (type: string, extra: Partial<MapConnection> = {}) =>
  ({ connectionType: 'standard', size: SIZE[type] ?? 'large', type, massStatus: 'stable', massUsed: 0, broken: false, ...extra }) as MapConnection;
const ship = (name: string, count = 1, kg = SHIPS.ships[name]): FleetShip => ({ id: name, name, kg, count });
const verdict = (type: string, ships: FleetShip[], extra: Partial<MapConnection> = {}, round = false) =>
  hopVerdict(hole(type, extra), fleetLoad(ships, round), specOf).verdict;

describe('per-jump caps, real hulls', () => {
  it('a frigate hole takes a Sabre, not a Stratios', () => {
    expect(verdict('A009', [ship('Sabre')])).toBe('ok');
    expect(verdict('A009', [ship('Stratios')])).toBe('tooBig');
  });
  it('a C1 hole takes a Nestor, not a Raven or an Orca', () => {
    expect(verdict('H121', [ship('Nestor')])).not.toBe('tooBig');
    expect(verdict('H121', [ship('Raven')])).toBe('tooBig');
    expect(verdict('N110', [ship('Orca')])).toBe('tooBig');
  });
  it('a large hole takes an Orca, not a Bowhead; the 410M C729 does', () => {
    expect(verdict('D845', [ship('Orca')])).toBe('ok');
    expect(verdict('D845', [ship('Bowhead')])).toBe('tooBig');
    expect(verdict('C729', [ship('Bowhead')])).not.toBe('tooBig');
  });
  it('freighters need a freighter hole; dreads a capital one; titans none', () => {
    expect(verdict('D845', [ship('Charon')])).toBe('tooBig');
    expect(verdict('A641', [ship('Charon')])).not.toBe('tooBig');
    expect(verdict('A641', [ship('Revelation')])).toBe('tooBig');
    expect(verdict('C140', [ship('Revelation')])).not.toBe('tooBig');
    expect(verdict('C140', [ship('Avatar')])).toBe('tooBig');
  });
  it('an Orca with a Higgs anchor (300M) still fits a large hole cold', () => {
    const fit = fitMass('[Orca, roller]\nLarge Higgs Anchor I', SHIPS);
    expect(fit.ok && fit.coldKg).toBe(300_000_000);
    expect(verdict('B274', [ship('Orca', 1, fit.ok ? fit.coldKg : 0)])).not.toBe('tooBig');
  });
});

describe('mass left, real totals', () => {
  it('ten battleships through a fresh C2 static: 993M against 0.9-2.2B left is a risk', () => {
    // "Stable" only says over half is left: 0.5 x 1.8B = 900M at worst.
    expect(verdict('B274', [ship('Raven', 10)])).toBe('risky');
    expect(verdict('B274', [ship('Raven', 9)])).toBe('crits');
    expect(verdict('B274', [ship('Raven', 5)])).toBe('ok');
  });
  it('a crit C2 static takes a few cruisers, not a battleship fleet', () => {
    expect(verdict('B274', [ship('Tengu', 5)], { massStatus: 'critical' })).toBe('risky');
    expect(verdict('B274', [ship('Raven', 3)], { massStatus: 'critical' })).toBe('no');
  });
  it('a 5B C3 exit takes ten battleships; there and back may crit it', () => {
    // 10 x 100.25M = 1.0B one way, 2.0B both; "stable" could be 2.25B left.
    expect(verdict('D845', [ship('Dominix', 10)])).toBe('ok');
    expect(verdict('D845', [ship('Dominix', 10)], {}, true)).toBe('crits');
  });
  it('mass logged through lowers what is left, even on a hole still marked stable', () => {
    // 1.5B logged through a 1.8-2.2B hole: 300-700M left.
    expect(verdict('B274', [ship('Raven', 5)], { massUsed: 1_500_000_000 })).toBe('risky');
    expect(verdict('B274', [ship('Raven', 8)], { massUsed: 1_500_000_000 })).toBe('no');
    expect(verdict('B274', [ship('Tengu', 5)], { massUsed: 1_500_000_000 })).toBe('ok');
  });
});

describe('fits pasted in EFT form, real modules', () => {
  it('a prop module adds to hot mass only; a Higgs anchor doubles both', () => {
    const tengu = fitMass('[Tengu, scout]\n10MN Afterburner II', SHIPS);
    expect(tengu).toMatchObject({ ok: true, coldKg: 14_400_000, hotKg: 19_400_000 });
    const raven = fitMass('[Raven, roller]\n100MN Afterburner II\nLarge Higgs Anchor I', SHIPS);
    expect(raven).toMatchObject({ ok: true, coldKg: 198_600_000, hotKg: 298_600_000 });
    const domi = fitMass('[Dominix, roller]\n500MN Microwarpdrive II /offline', SHIPS);
    expect(domi).toMatchObject({ ok: true, coldKg: 100_250_000, hotKg: 100_250_000 });
  });
});

describe('a route on the local test chain', () => {
  // Home -B274- HS, Home -K162- J230047 -M267- J140050; Home -K162- J143513 -D845- Osmon,
  // J143513 -K162- J151520 -P060- J115738 -N110- Nourvukaiken.
  const SPEC2: Record<string, HoleSpec> = {
    ...SPECS, M267: { totalMass: 1_000_000_000, maxJumpMass: 375_000_000 }, P060: { totalMass: 500_000_000, maxJumpMass: 62_000_000 },
  };
  const L = (id: string, a: string, b: string, type: string, size: MapConnection['size'] = 'large') =>
    ({ ...hole(type, { size }), id, sourceId: a, targetId: b }) as MapConnection;
  const chain = [
    L('home-hs', 'home', 'hek', 'B274'),
    L('home-a', 'home', 'j143', 'K162'),
    L('a-osmon', 'j143', 'osmon', 'D845'),
    L('a-b', 'j143', 'j151', 'K162'),
    L('b-c', 'j151', 'j115', 'P060', 'medium'),
    L('c-nour', 'j115', 'nour', 'N110', 'medium'),
  ];
  const plan = (to: string, ships: FleetShip[]) => planTransit(chain, 'home', to, fleetLoad(ships, false), (c) => SPEC2[c]);

  it('battleships reach Osmon over the K162 (mass unknown) and the C3 exit', () => {
    const t = plan('osmon', [ship('Raven', 5)])!;
    expect(t.hops.map((h) => h.connectionId)).toEqual(['home-a', 'a-osmon']);
    expect(t.verdict).toBe('unknown');
  });
  it('battleships cannot reach Nourvukaiken: the C1 holes stop them; cruisers can', () => {
    expect(plan('nour', [ship('Raven')])).toBeNull();
    expect(plan('nour', [ship('Tengu', 3)])?.hops).toHaveLength(4);
  });
});

describe('ship view on real hole types', () => {
  const capOf = (code: string) => SPECS[code]?.maxJumpMass;
  it('capitals pass a capital hole only; freighters a freighter hole', () => {
    expect(linkPasses(hole('C140'), 'capital', capOf)).toBe(true);
    expect(linkPasses(hole('A641'), 'capital', capOf)).toBe(false);
    expect(linkPasses(hole('A641'), 'freighter', capOf)).toBe(true);
    expect(linkPasses(hole('D845'), 'freighter', capOf)).toBe(false);
    expect(linkPasses(hole('D845'), 'large', capOf)).toBe(true);
    expect(linkPasses(hole('H121'), 'large', capOf)).toBe(false);
    expect(linkPasses(hole('A009'), 'medium', capOf)).toBe(false);
  });
});
