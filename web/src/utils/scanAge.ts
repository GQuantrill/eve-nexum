// Scan age view (map-tools-design.md, tool 5): how long ago each system was
// last scanned. A system's last scan is its newest signature or anomaly
// update: a paste moves every signature it still lists (POST .../seen).

export type ScanAge = 'fresh' | 'recent' | 'old' | 'never';

const HOUR = 3_600_000;
/** Under 2h fresh, under 12h recent, else old. */
export const FRESH_MS = 2 * HOUR;
export const RECENT_MS = 12 * HOUR;

export function scanAge(lastScanMs: number | undefined, now: number): ScanAge {
  if (lastScanMs == null) return 'never';
  const age = now - lastScanMs;
  if (age < FRESH_MS) return 'fresh';
  if (age < RECENT_MS) return 'recent';
  return 'old';
}

/** Short age text: "5m", "3h", "2d". */
export function shortAge(lastScanMs: number, now: number): string {
  const m = Math.max(0, Math.floor((now - lastScanMs) / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/** Newest update per system, from the map-wide signature and anomaly rows. */
export function lastScanIndex(rows: Iterable<{ systemId: string; updatedAt?: string | null }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    if (!r.updatedAt) continue;
    const t = Date.parse(r.updatedAt);
    if (!Number.isFinite(t)) continue;
    if (!(out[r.systemId] >= t)) out[r.systemId] = t;
  }
  return out;
}
