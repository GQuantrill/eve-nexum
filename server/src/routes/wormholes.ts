import { Router } from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from '../db.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { createLogger } from '../utils/logger.js';
import { loadShipMasses } from '../services/shipMass.js';

const router = Router();
router.use(requireAuth);
const log = createLogger('wormholes');

// Wormhole stats are derived live from the SDE we've already imported: CCP
// encodes them as dogma attributes on the "Wormhole XXX" item types, so a CCP
// rebalance flows in automatically on the next SDE re-seed — no file edit, no
// rebuild. The one thing CCP does NOT encode is `src` ("where can this WH
// appear"), which is community knowledge; that stays curated in
// data/wormholes.json and is merged in here by code. (static / sibling_groups
// live in that file too but aren't served by this endpoint.)
// Dogma attribute ids (verified against the `dogma_attributes` name table):
//   1381 wormholeTargetSystemClass
//   1382 wormholeMaxStableTime  (MINUTES)
//   1383 wormholeMaxStableMass  (total, kg)
//   1384 wormholeMassRegeneration (kg)
//   1385 wormholeMaxJumpMass    (per-jump cap, kg — the "size" determinant)
const ATTR = { destClass: 1381, maxTime: 1382, totalMass: 1383, massRegen: 1384, maxJumpable: 1385 };

// CCP's wormholeTargetSystemClass values → our destination codes.
const CLASS_MAP: Record<number, string> = {
  1: 'c1', 2: 'c2', 3: 'c3', 4: 'c4', 5: 'c5', 6: 'c6',
  7: 'hs', 8: 'ls', 9: 'ns',
  12: 'thera', 13: 'c13',
  14: 'drifter', 15: 'drifter', 16: 'drifter', 17: 'drifter', 18: 'drifter',
  25: 'pochven',
};

// Destination override by WH code, for holes the SDE leaves with dest_class=-1
// (no standard destination attribute). C729 is the Pochven (Triglavian) hole —
// it leads into Pochven, but CCP never set its destination class in dogma, so
// without this it would be skipped as "unmapped".
const DEST_OVERRIDE: Record<string, string> = {
  C729: 'pochven',
};

// Curated, non-derivable fields, keyed by WH code. Also the fallback source for
// codes that aren't in dogma at all (e.g. K162, the generic "return side").
interface CuratedSpec {
  src?:               string[] | null;
  total_mass?:        number | null;
  max_mass_per_jump?: number | null;
  mass_regen?:        number | null;
  lifetime?:          number | null;
  dest?:              string | null;
}

export interface WormholeSpec {
  totalMass:      number; // kg
  maxJumpMass:    number; // kg
  massRegen:      number; // kg/hour
  lifetimeHours:  number;
  dest:           string;
  src:            string[];
}

function loadCurated(): Record<string, CuratedSpec> {
  try {
    return JSON.parse(
      readFileSync(join(process.cwd(), 'data', 'wormholes.json'), 'utf8'),
    ) as Record<string, CuratedSpec>;
  } catch (err) {
    log.error('Failed to load curated data/wormholes.json:', err);
    return {};
  }
}

let cache: Record<string, WormholeSpec> | null = null;
let inflight: Promise<Record<string, WormholeSpec>> | null = null;

// Drop the cached specs so the next request rebuilds them from the DB. Called
// after an SDE re-seed, which may have changed WH dogma values or added types.
export function resetWormholeCache(): void {
  cache = null;
  inflight = null;
}

async function loadSpecs(): Promise<Record<string, WormholeSpec>> {
  if (cache) return cache;
  if (inflight) return inflight;
  inflight = (async () => {
    const curated = loadCurated();

    const { rows } = await db.query<{
      name:         string;
      dest_class:   string | null;
      total_mass:   string | null;
      max_jumpable: string | null;
      mass_regen:   string | null;
      max_time:     string | null;
    }>(`
      SELECT
        t.name,
        MAX(CASE WHEN d.attribute_id = ${ATTR.destClass}   THEN d.value END) AS dest_class,
        MAX(CASE WHEN d.attribute_id = ${ATTR.totalMass}   THEN d.value END) AS total_mass,
        MAX(CASE WHEN d.attribute_id = ${ATTR.maxJumpable} THEN d.value END) AS max_jumpable,
        MAX(CASE WHEN d.attribute_id = ${ATTR.massRegen}   THEN d.value END) AS mass_regen,
        MAX(CASE WHEN d.attribute_id = ${ATTR.maxTime}     THEN d.value END) AS max_time
      FROM item_types t
      LEFT JOIN item_dogma_attributes d ON d.type_id = t.id
      WHERE t.name ~ '^Wormhole [A-Z][0-9]{3}$'
      GROUP BY t.id, t.name
      HAVING MAX(CASE WHEN d.attribute_id = ${ATTR.destClass} THEN d.value END) IS NOT NULL
      ORDER BY t.name
    `);

    const out: Record<string, WormholeSpec> = {};
    const newCodes: string[] = [];
    const unmapped: string[] = [];

    for (const row of rows) {
      const code = row.name.replace(/^Wormhole\s+/, '');
      const destNum = row.dest_class != null ? Math.round(parseFloat(row.dest_class)) : null;
      const dest = (destNum != null ? CLASS_MAP[destNum] : null) ?? DEST_OVERRIDE[code] ?? null;
      if (!dest) { unmapped.push(`${code} (dest_class=${row.dest_class})`); continue; }

      const cur = curated[code];
      if (!cur) newCodes.push(code);

      out[code] = {
        totalMass:     Math.round(parseFloat(row.total_mass   ?? '0')),
        maxJumpMass:   Math.round(parseFloat(row.max_jumpable ?? '0')),
        massRegen:     Math.round(parseFloat(row.mass_regen   ?? '0')),
        // The attribute is minutes. Keep a tenth of an hour: frigate holes live
        // 270 min, and whole hours turned their 4.5 h into 5 h everywhere.
        lifetimeHours: row.max_time != null
                         ? Math.round(parseFloat(row.max_time) / 6) / 10
                         : cur?.lifetime ?? 0,
        dest,
        src:           cur?.src ?? [],
      };
    }

    // Curated codes that aren't in dogma (e.g. K162, the generic "return side")
    // — serve them from the file verbatim, preserving the exact shape the old
    // file-only loader emitted (null stat fields pass through unchanged).
    for (const [code, spec] of Object.entries(curated)) {
      if (out[code]) continue;
      out[code] = {
        totalMass:     spec.total_mass as number,
        maxJumpMass:   spec.max_mass_per_jump as number,
        massRegen:     spec.mass_regen ?? 0,
        lifetimeHours: spec.lifetime as number,
        dest:          spec.dest as string,
        src:           spec.src ?? [],
      };
    }

    log.info(`Loaded ${Object.keys(out).length} wormhole type specs (derived from SDE dogma + curated src)`);
    // Dedupe before reporting: a single WH code can have many SDE item types
    // (e.g. C729 has 27 Pochven variants), which would otherwise repeat the code
    // once per row in these warnings.
    const uniqNew = [...new Set(newCodes)];
    if (uniqNew.length) {
      log.warn(`${uniqNew.length} WH code(s) in the SDE have no curated src yet (showing with src: []): ${uniqNew.join(', ')}`);
    }
    const uniqUnmapped = [...new Set(unmapped)];
    if (uniqUnmapped.length) {
      log.warn(`${uniqUnmapped.length} WH type(s) have an unmapped destination class (skipped): ${uniqUnmapped.join(', ')}`);
    }

    cache = out;
    inflight = null;
    return out;
  })();
  return inflight;
}

// Per-jump mass thresholds (kg) — MUST mirror web/src/utils/wormholeSize.ts's
// WH_JUMP_MASS so the server and client classify a hole's size identically.
const WH_JUMP_MASS = { xl: 1_000_000_000, large: 300_000_000, medium: 62_000_000 } as const;

export type WhSizeClass = 'xl' | 'large' | 'medium' | 'small';

function sizeClassForMass(maxJumpMass: number | null | undefined): WhSizeClass | null {
  if (!maxJumpMass || maxJumpMass <= 0) return null;
  if (maxJumpMass >= WH_JUMP_MASS.xl)     return 'xl';
  if (maxJumpMass >= WH_JUMP_MASS.large)  return 'large';
  if (maxJumpMass >= WH_JUMP_MASS.medium) return 'medium';
  return 'small';
}

// The nominal size class for a wormhole code (e.g. 'Q003' -> 'small'), derived
// from the SDE per-jump mass cap. null when the code is unknown/unscanned
// (e.g. a bare K162) so callers can fall back. Best-effort: a spec-load failure
// yields null rather than throwing into the caller.
export async function whSizeForCode(code: string | null | undefined): Promise<WhSizeClass | null> {
  if (!code) return null;
  try {
    const specs = await loadSpecs();
    return sizeClassForMass(specs[code.toUpperCase()]?.maxJumpMass);
  } catch {
    return null;
  }
}

router.get('/types', async (_req, res) => {
  try {
    res.json(await loadSpecs());
  } catch (err) {
    log.error('Failed to build wormhole specs:', err);
    res.status(500).json({ error: 'Wormhole specs unavailable' });
  }
});

// Ship and module masses, for working out a pasted fit's cold and hot mass.
router.get('/ship-masses', async (_req, res) => {
  try {
    res.json(await loadShipMasses());
  } catch (err) {
    log.error('Failed to load ship masses:', err);
    res.status(500).json({ error: 'Ship masses unavailable' });
  }
});

export default router;
