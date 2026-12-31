import { Router } from 'express';
import { optionalAuth } from '../middleware/optionalAuth.js';
import { createLogger } from '../utils/logger.js';
import { TtlValue, cachedJsonHandler } from '../utils/cache.js';

// Null-sec storm locations from EVE-Scout's public API (ESI doesn't expose
// them). It used to scrape the EveScout Rescue stormtrack page; the API gives
// the same reports as JSON, with system ids and real timestamps. Mirrors the
// incursions pipeline: in-memory TtlValue, one shared fetch on cache miss,
// fall back to stale on upstream errors.

const router = Router();
router.use(optionalAuth);
const log = createLogger('storms');

const SOURCE_URL    = 'https://api.eve-scout.com/v2/public/observations';
const CACHE_TTL_MS  = 30 * 60 * 1000;
const FETCH_TIMEOUT = 15_000;

export type StormType = 'electric' | 'gamma' | 'exotic' | 'plasma' | 'unknown';

export interface StormSystem {
  eveSystemId:    number | null;
  systemName:     string;
  regionName:     string;
  stormName:      string;        // e.g. "Plasma A"
  stormType:      StormType;
  lastReport:     string;        // "Dec-29@14:46" (EVE time), shown as-is
  /** When it was reported, ISO; null if the feed had no usable time. */
  reportedAt:     string | null;
  hoursInSystem:  number | null;
  reportedBy:     string;
}

const cache = new TtlValue<StormSystem[]>(CACHE_TTL_MS);

const TYPES: StormType[] = ['electric', 'gamma', 'exotic', 'plasma'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Dec-29@14:46", in EVE time (UTC), as the stormtrack page showed it. */
function reportLabel(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${MONTHS[d.getUTCMonth()]}-${p(d.getUTCDate())}@${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The storms in EVE-Scout's observations feed. Exported for tests. */
export function parseObservations(data: unknown): StormSystem[] {
  if (!Array.isArray(data)) throw new Error('storm feed is not a list');
  const out: StormSystem[] = [];
  for (const o of data as Record<string, unknown>[]) {
    if (!o || typeof o !== 'object' || o.observation_category !== 'storm') continue;
    const systemName = str(o.system_name).trim();
    if (!systemName) continue;
    // observation_type is "<kind>_<a|b>": electric_a, plasma_b, ...
    const [kind, variant] = str(o.observation_type).toLowerCase().split('_');
    const stormType = (TYPES as string[]).includes(kind) ? kind as StormType : 'unknown';
    const stormName = stormType === 'unknown'
      ? str(o.display_name) || 'Storm'
      : `${kind[0].toUpperCase()}${kind.slice(1)}${variant ? ` ${variant.toUpperCase()}` : ''}`;
    const at = new Date(str(o.created_at));
    const ok = !Number.isNaN(at.getTime());
    const hours = o.hours_in_system == null ? NaN : Number(o.hours_in_system);
    const id = Number(o.system_id);
    out.push({
      eveSystemId:   Number.isInteger(id) && id > 0 ? id : null,
      systemName,
      regionName:    str(o.region_name),
      stormName,
      stormType,
      lastReport:    ok ? reportLabel(at) : '',
      reportedAt:    ok ? at.toISOString() : null,
      hoursInSystem: Number.isFinite(hours) ? hours : null,
      reportedBy:    str(o.created_by_name),
    });
  }
  return out;
}

async function fetchStorms(): Promise<StormSystem[]> {
  const res = await fetch(SOURCE_URL, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
    headers: { 'User-Agent': 'nexum-storms', Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseObservations(await res.json());
}

router.get('/', cachedJsonHandler(cache, fetchStorms, {
  log, logMsg: 'storm fetch failed:', errorMsg: 'Failed to fetch storms',
}));

export default router;
