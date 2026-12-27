import { describe, it, expect } from 'vitest';
import { fitMass, type ShipMassTable } from './fitMass';

const table: ShipMassTable = {
  ships: { Dominix: 100_250_000, Devoter: 14_000_000 },
  mods: {
    '500MN Microwarpdrive II': { add: 50_000_000, prop: true },
    '100MN Afterburner II': { add: 50_000_000, prop: true },
    '50MN Microwarpdrive II': { add: 5_000_000, prop: true },
    '1600mm Steel Plates II': { add: 3_750_000 },
    'Large Higgs Anchor I': { pct: 100 },
  },
};

const ok = (text: string) => {
  const r = fitMass(text, table);
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe('fitMass', () => {
  it('adds the prop mod only when hot', () => {
    const r = ok('[Dominix, Roller]\nDamage Control II\n\n500MN Microwarpdrive II\n');
    expect(r).toMatchObject({ hull: 'Dominix', fitName: 'Roller', coldKg: 100_250_000, hotKg: 150_250_000, prop: true });
  });

  it('doubles everything, prop included, with a Higgs Anchor', () => {
    const r = ok('[Dominix, Higgs roller]\n1600mm Steel Plates II\n1600mm Steel Plates II\n500MN Microwarpdrive II\nLarge Higgs Anchor I');
    expect(r.coldKg).toBe(2 * (100_250_000 + 7_500_000));
    expect(r.hotKg).toBe(2 * (100_250_000 + 7_500_000 + 50_000_000));
    expect(r.higgs).toBe(true);
  });

  it('counts only the heaviest prop mod, and none offline', () => {
    expect(ok('[Dominix]\n50MN Microwarpdrive II\n500MN Microwarpdrive II').hotKg).toBe(150_250_000);
    const off = ok('[Dominix]\n500MN Microwarpdrive II /OFFLINE');
    expect(off.hotKg).toBe(off.coldKg);
    expect(off.prop).toBe(false);
  });

  it('skips charges, empty slots, drones and cargo, and ignores case', () => {
    const r = ok([
      '[dominix, x]', '[Empty High slot]', '1600MM steel plates ii, Some Charge',
      'Hammerhead II x5', '1600mm Steel Plates II x10',
    ].join('\n'));
    expect(r.hull).toBe('Dominix');
    expect(r.coldKg).toBe(100_250_000 + 3_750_000);
  });

  it('reads a fit pasted from a client in another language', () => {
    const t: ShipMassTable = { ...table, aliases: { 'ドミニックス': 'Dominix', '500mn-mikrowarpantrieb ii': '500MN Microwarpdrive II', 'gone': 'Nothing' } };
    const r = fitMass('[ドミニックス, ロール]\n500MN-Mikrowarpantrieb II', t);
    expect(r).toMatchObject({ ok: true, hull: 'Dominix', coldKg: 100_250_000, hotKg: 150_250_000 });
    expect(fitMass('[Gone, x]', t)).toMatchObject({ ok: false, error: 'unknownShip' });
  });

  it('reports a missing ship line or an unknown ship', () => {
    expect(fitMass('500MN Microwarpdrive II', table)).toEqual({ ok: false, error: 'noHeader' });
    expect(fitMass('[Dominator, x]\n', table)).toEqual({ ok: false, error: 'unknownShip', hull: 'Dominator' });
  });
});
