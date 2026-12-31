import { Router } from 'express';
import { db } from '../db.js';
import { optionalAuth } from '../middleware/optionalAuth.js';
import { createLogger } from '../utils/logger.js';
import { TtlValue, cachedJsonHandler } from '../utils/cache.js';

// Scrapes the EveScout Rescue stormtrack page — the only public-facing
// source for null-sec storm locations right now (ESI doesn't expose
// them). Mirrors the incursions pipeline: in-memory TtlValue, one shared
// fetch on cache miss, fall back to stale on upstream errors.

const router = Router();
router.use(optionalAuth);
const log = createLogger('storms');

const SOURCE_URL    = 'https://evescoutrescue.com/home/stormtrack.php';
const CACHE_TTL_MS  = 30 * 60 * 1000;
const FETCH_TIMEOUT = 15_000;

export type StormType = 'electric' | 'gamma' | 'exotic' | 'plasma' | 'unknown';

export interface StormSystem {
  eveSystemId:    number | null; // null when resolution failed (rare)
  systemName:     string;
  regionName:     string;
  stormName:      string;        // e.g. "Plasma A"
  stormType:      StormType;
  lastReport:     string;        // raw "May-18@19:19" — display as-is
  hoursInSystem:  number | null; // numeric where parseable
  reportedBy:     string;
}

const cache = new TtlValue<StormSystem[]>(CACHE_TTL_MS);

function classifyStorm(label: string): StormType {
  const l = label.toLowerCase();
  if (l.includes('electric')) return 'electric';
  if (l.includes('gamma'))    return 'gamma';
  if (l.includes('exotic'))   return 'exotic';
  if (l.includes('plasma'))   return 'plasma';
  return 'unknown';
}

// Resolve a batch of system names to eve_system_id in a single query.
// Returns a name→id map; names that didn't match aren't keyed.
async function resolveSystemIds(names: string[]): Promise<Map<string, number>> {
  if (names.length === 0) return new Map();
  const { rows } = await db.query<{ id: number; name: string }>(
    `SELECT id, name FROM solar_systems WHERE name = ANY($1::text[])`,
    [names],
  );
  return new Map(rows.map((r) => [r.name, r.id]));
}

// A parsed HTML node, as much of parse5's tree as the table reader needs.
interface HtmlNode {
  nodeName:    string;
  value?:      string;
  childNodes?: HtmlNode[];
  content?:    HtmlNode; // <template>
}

/** Every element below `node` (document order) whose tag is `tag`. */
function findAll(node: HtmlNode, tag: string, out: HtmlNode[] = []): HtmlNode[] {
  for (const c of node.childNodes ?? []) {
    if (c.nodeName === tag) out.push(c);
    findAll(c, tag, out);
  }
  return out;
}

/** The node's text, trimmed, as a browser's textContent would give it. */
function textOf(node: HtmlNode): string {
  const parts: string[] = [];
  const walk = (n: HtmlNode) => {
    if (n.nodeName === '#text') parts.push(n.value ?? '');
    for (const c of n.childNodes ?? []) walk(c);
  };
  walk(node);
  return parts.join('').trim();
}

/** The storm rows from the stormtrack page's HTML. Exported for tests. */
export async function parseStormTable(html: string): Promise<Array<Omit<StormSystem, 'eveSystemId'>>> {
  // parse5 is ESM-only and this server builds as CommonJS: import it lazily.
  const { parse } = await import('parse5');
  const doc = parse(html) as unknown as HtmlNode;

  // The page renders storms as table rows. Header row tells us which column
  // is which -- don't hard-code positions, the site has reshuffled columns
  // before. Match by label (case-insensitive).
  const headersOf = (t: HtmlNode) => findAll(t, 'th').map((th) => textOf(th).toLowerCase());
  const table = findAll(doc, 'table').find((t) => {
    const h = headersOf(t);
    return h.includes('region') && h.includes('system');
  });
  if (!table) throw new Error('storm table not found on page');

  const headers = headersOf(table);
  const colIdx = (label: string) => headers.findIndex((h) => h === label);
  const idx = {
    region:   colIdx('region'),
    system:   colIdx('system'),
    name:     colIdx('name'),
    type:     colIdx('type'),
    report:   colIdx('last report'),
    hours:    colIdx('hours in system'),
    reporter: colIdx('reported by'),
  };

  const raw: Array<Omit<StormSystem, 'eveSystemId'>> = [];
  for (const body of findAll(table, 'tbody')) {
    for (const tr of findAll(body, 'tr')) {
      const cells = findAll(tr, 'td').map(textOf);
      if (cells.length === 0) continue;
      const cell = (i: number) => (i >= 0 ? cells[i] ?? '' : '');
      const system = cell(idx.system);
      if (!system) continue;
      const name  = cell(idx.name);
      const hours = parseFloat(cell(idx.hours));
      raw.push({
        systemName:    system,
        regionName:    cell(idx.region),
        stormName:     name,
        stormType:     classifyStorm(`${cell(idx.type)} ${name}`),
        lastReport:    cell(idx.report),
        hoursInSystem: Number.isFinite(hours) ? hours : null,
        reportedBy:    cell(idx.reporter),
      });
    }
  }
  return raw;
}

async function fetchAndParse(): Promise<StormSystem[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);
  let html: string;
  try {
    const res = await fetch(SOURCE_URL, { signal: ctrl.signal, headers: { 'User-Agent': 'pathfinder-storm-scraper' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    html = await res.text();
  } finally {
    clearTimeout(timer);
  }

  const raw = await parseStormTable(html);

  const idMap = await resolveSystemIds(raw.map((r) => r.systemName));
  return raw.map((r) => ({ ...r, eveSystemId: idMap.get(r.systemName) ?? null }));
}

router.get('/', cachedJsonHandler(cache, fetchAndParse, {
  log, logMsg: 'storm scrape failed:', errorMsg: 'Failed to fetch storms',
}));

export default router;
