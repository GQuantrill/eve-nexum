import { describe, it, expect, beforeEach } from 'vitest';
import { ensureIntegrationDb, truncateAll } from '../test/integrationDb.js';
import { db } from '../db.js';
import { loadShipMasses, resetShipMassCache } from './shipMass.js';

const dbReady = await ensureIntegrationDb();

describe.skipIf(!dbReady)('ship masses from the SDE (integration)', () => {
  beforeEach(async () => {
    await truncateAll();
    resetShipMassCache();
    await db.query(`INSERT INTO item_categories (id, name, published) VALUES (6, 'Ship', true), (7, 'Module', true)`);
    await db.query(`INSERT INTO item_groups (id, name, category_id, published) VALUES
      (27, 'Battleship', 6, true), (46, 'Propulsion Module', 7, true), (329, 'Armor Plate', 7, true),
      (1, 'Rig Anchor', 7, true), (2, 'Mass Entanglers', 7, true), (3, 'Damage Control', 7, true)`);
    await db.query(`INSERT INTO item_types (id, name, group_id, mass, published) VALUES
      (645, 'Dominix', 27, 100250000, true), (999, 'Hidden Hull', 27, 1, false),
      (10, '500MN Microwarpdrive II', 46, NULL, true), (11, '1600mm Steel Plates II', 329, NULL, true),
      (12, 'Large Higgs Anchor I', 1, 200, true), (13, 'Zero-Point Mass Entangler', 2, NULL, true),
      (14, 'Damage Control II', 3, NULL, true)`);
    await db.query(`UPDATE item_types SET names = '{"de": "500MN-Mikrowarpantrieb II", "ru": "Микроварпдрайв 500MN II"}' WHERE id = 10`);
    await db.query(`UPDATE item_types SET names = '{"ja": "ドミニックス"}' WHERE id = 645`);
    await db.query(`INSERT INTO item_dogma_attributes (type_id, attribute_id, value) VALUES
      (10, 796, 50000000), (11, 796, 3750000), (12, 1131, 100), (13, 1131, -80), (14, 974, 15)`);
  });

  it('lists published hulls and the modules that change mass', async () => {
    const t = await loadShipMasses();
    expect(t.ships).toEqual({ Dominix: 100250000 });
    expect(t.mods).toEqual({
      '500MN Microwarpdrive II': { add: 50000000, prop: true },
      '1600mm Steel Plates II': { add: 3750000 },
      'Large Higgs Anchor I': { pct: 100 },
    });
    expect(t.aliases).toEqual({
      '500mn-mikrowarpantrieb ii': '500MN Microwarpdrive II',
      'микроварпдрайв 500mn ii': '500MN Microwarpdrive II',
      'ドミニックス': 'Dominix',
    });
  });
});
