import { db } from '../db.js';

// Ship and module masses for the roll planner's "paste a fit", read from the
// SDE we already import. EVE adds a module's massAddition to the ship's mass
// (armor plates always; propulsion modules only while running), and a Higgs
// Anchor rig then raises the total by its massBonusPercentage.

const ATTR_MASS_ADDITION = 796;
const ATTR_MASS_BONUS_PCT = 1131;
const CATEGORY_SHIP = 6;
const CATEGORY_MODULE = 7;

export interface ModMass {
  add?: number;   // kg added to the ship
  prop?: true;    // only while the module runs (afterburner / microwarpdrive)
  pct?: number;   // percent added to the whole mass (Higgs Anchor: 100)
}

export interface ShipMassTable {
  ships: Record<string, number>;
  mods: Record<string, ModMass>;
  /** Names in EVE's other client languages, lower-cased, to the English
   *  name: a fit copied from a German client reads the same. Empty until an
   *  SDE import has stored them (item_types.names). */
  aliases: Record<string, string>;
}

let cache: ShipMassTable | null = null;
let inflight: Promise<ShipMassTable> | null = null;

export function resetShipMassCache(): void {
  cache = null;
  inflight = null;
}

export async function loadShipMasses(): Promise<ShipMassTable> {
  if (cache) return cache;
  if (inflight) return inflight;
  inflight = (async () => {
    const ships = await db.query<{ name: string; mass: string; names: Record<string, unknown> | null }>(`
      SELECT t.name, t.mass, t.names FROM item_types t
      JOIN item_groups g ON g.id = t.group_id
      WHERE g.category_id = $1 AND t.published AND t.mass > 0
    `, [CATEGORY_SHIP]);
    const mods = await db.query<{ name: string; grp: string; attribute_id: number; value: string; names: Record<string, unknown> | null }>(`
      SELECT t.name, g.name AS grp, d.attribute_id, d.value, t.names FROM item_types t
      JOIN item_groups g ON g.id = t.group_id
      JOIN item_dogma_attributes d ON d.type_id = t.id
      WHERE g.category_id = $1 AND d.attribute_id IN ($2, $3) AND d.value <> 0
    `, [CATEGORY_MODULE, ATTR_MASS_ADDITION, ATTR_MASS_BONUS_PCT]);

    const out: ShipMassTable = { ships: {}, mods: {}, aliases: {} };
    const alias = (name: string, names: Record<string, unknown> | null) => {
      for (const v of Object.values(names ?? {})) {
        if (typeof v === 'string' && v.length <= 200) out.aliases[v.toLowerCase()] ??= name;
      }
    };
    for (const r of ships.rows) { out.ships[r.name] = Math.round(Number(r.mass)); alias(r.name, r.names); }
    for (const r of mods.rows) {
      const v = Number(r.value);
      if (!Number.isFinite(v)) continue;
      alias(r.name, r.names);
      if (r.attribute_id === ATTR_MASS_ADDITION) {
        const m = (out.mods[r.name] ??= {});
        m.add = Math.round(v);
        if (r.grp === 'Propulsion Module') m.prop = true;
      } else if (r.grp === 'Rig Anchor' && v > 0) {
        // Only the passive rig. The Zero-Point Mass Entangler is an active
        // module that rollers don't run through holes.
        (out.mods[r.name] ??= {}).pct = v;
      }
    }
    cache = out;
    return out;
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}
