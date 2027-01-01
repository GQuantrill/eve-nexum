import { Router } from 'express';
import { buildUsageReport, usageShareValid, type UsageReport } from '../services/usageStats.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('usage');

// GET /api/usage/:token -- the usage page behind its shareable link (made in
// the admin Reports tab). No sign-in: the link is the key.
export const usageRouter = Router();

// The report reads GA and every install's history: build it in the
// background and serve the last copy. Older than FRESH_MS, a viewer still gets
// it at once and a new one is built behind them; older than STALE_MS (or none
// yet), the viewer waits for the build. One build at a time.
const FRESH_MS = 10 * 60_000;
const STALE_MS = 6 * 60 * 60_000;
let cached: { at: number; report: UsageReport } | null = null;
let building: Promise<UsageReport> | null = null;

function rebuild(): Promise<UsageReport> {
  building ??= (async () => {
    const t0 = Date.now();
    try {
      const report = await buildUsageReport();
      cached = { at: Date.now(), report };
      log.info(`usage report built in ${Date.now() - t0} ms`);
      return report;
    } finally {
      building = null;
    }
  })();
  return building;
}

export async function cachedUsageReport(): Promise<UsageReport> {
  const age = cached ? Date.now() - cached.at : Infinity;
  if (cached && age < FRESH_MS) return cached.report;
  if (cached && age < STALE_MS) {
    rebuild().catch((err) => log.warn('usage report rebuild failed:', err instanceof Error ? err.message : String(err)));
    return cached.report;
  }
  return rebuild();
}

/** Build the first copy soon after start, so the first viewer doesn't wait. */
export function warmUsageReport(): void {
  setTimeout(() => {
    rebuild().catch((err) => log.warn('usage report warm-up failed:', err instanceof Error ? err.message : String(err)));
  }, 30_000).unref();
}

usageRouter.get('/:token', async (req, res) => {
  if (!(await usageShareValid(req.params.token))) { res.status(404).json({ error: 'not found' }); return; }
  try {
    res.json({ report: await cachedUsageReport() });
  } catch (err) {
    log.error('usage report failed:', err);
    res.status(500).json({ error: 'report failed' });
  }
});
