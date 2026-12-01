// A scanned site's tier: its name with the pirate faction taken out, so the
// same site run by different factions counts as one. "Ruined Sansha Crystal
// Quarry" and "Ruined Guristas Crystal Quarry" are the same site to a scanner
// (same tier, same difficulty), as are "Sansha Haven" and "Guristas Haven".
//
// Used by the systems report's per-type breakdown. Names are what scouts
// pasted, so this is forgiving: case and spacing are evened out, a leading
// "Detected" (how some scan results read) is dropped, and anything that has
// no faction in it is left as it is.

// Longest first, so "Blood Raiders" goes before "Blood Raider".
const FACTIONS = [
  'blood raiders', 'blood raider', 'rogue drones', 'rogue drone',
  "sansha's", 'sanshas', 'sansha', 'guristas', 'gurista',
  'serpentis', 'angels', 'angel',
];

const FACTION_RE = new RegExp(`\\b(?:${FACTIONS.join('|')})(?=\\s|$)`, 'gi');

function titleCase(s: string): string {
  return s.replace(/\b([a-z])([a-z']*)/g, (_m, a: string, b: string) => a.toUpperCase() + b);
}

/** The tier key and display name for a site name, or null for a blank one. */
export function siteTier(raw: string | null | undefined): { key: string; label: string } | null {
  let s = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  s = s.replace(/^detected\s+/i, '');
  const stripped = s.replace(FACTION_RE, ' ').replace(/\s+/g, ' ').trim();
  // A name that was only a faction keeps it rather than becoming empty.
  const base = stripped || s;
  const key = base.toLowerCase();
  return { key, label: titleCase(key) };
}

/** Where a site is, as far as its scanning level cares: a couple of sites
 *  are a level lower in wormhole space than in null-sec. */
export type TierSpace = 'wh' | 'null' | 'other';

export interface SiteTierRow {
  tier:    string;
  count:   number;
  bySpace: Record<TierSpace, number>;
}

/**
 * Group counted names into tiers, biggest first. `rows` are (name, count,
 * space) triples; blank names are counted under `blankLabel` so the totals
 * still add up to the type's count.
 */
export function groupSiteTiers(
  rows: Array<{ name: string | null; cnt: number; space?: TierSpace }>,
  blankLabel = '',
): SiteTierRow[] {
  const out = new Map<string, SiteTierRow>();
  for (const r of rows) {
    const t = siteTier(r.name) ?? { key: '', label: blankLabel };
    let cur = out.get(t.key);
    if (!cur) { cur = { tier: t.label, count: 0, bySpace: { wh: 0, null: 0, other: 0 } }; out.set(t.key, cur); }
    cur.count += r.cnt;
    cur.bySpace[r.space ?? 'other'] += r.cnt;
  }
  return [...out.values()].sort((a, b) => b.count - a.count || a.tier.localeCompare(b.tier));
}
