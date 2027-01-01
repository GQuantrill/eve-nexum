import { siteLevel } from './siteLevel';

// The systems report's scan-level breakdown: named combat / relic / data / gas
// sites counted by level (1-5), per type and all together. Levels come from
// the same list the signature table's Lvl column uses; a name that isn't on it
// (a typo, an event site) counts as "not known" rather than being guessed.

export const LEVEL_TYPES = ['combat', 'relic', 'data', 'gas'] as const;
export type LevelType = typeof LEVEL_TYPES[number];
export const LEVELS = [1, 2, 3, 4, 5] as const;

export interface SiteNameCount {
  type: string;
  name: string;
  /** Where the sites were: wormhole, null-sec, or other space. */
  space: 'wh' | 'null' | 'other';
  count: number;
}

export interface LevelMix {
  /** Sites per level, index 0 = level 1. */
  byLevel: number[];
  /** Sites with a known level (the sum of byLevel). */
  known: number;
  /** Named sites whose level isn't known. */
  unknown: number;
}

// siteLevel reads a map system class; one class stands for each space.
const CLASS_FOR: Record<SiteNameCount['space'], string> = { wh: 'C3', null: 'NS', other: 'HS' };

const empty = (): LevelMix => ({ byLevel: [0, 0, 0, 0, 0], known: 0, unknown: 0 });

/** Level counts per type, and `all` for the four types together. */
export function siteLevelMix(rows: SiteNameCount[]): Record<LevelType | 'all', LevelMix> {
  const out = { all: empty() } as Record<LevelType | 'all', LevelMix>;
  for (const t of LEVEL_TYPES) out[t] = empty();
  for (const r of rows) {
    if (!(LEVEL_TYPES as readonly string[]).includes(r.type)) continue;
    const l = siteLevel(r.name, CLASS_FOR[r.space]);
    for (const mix of [out[r.type as LevelType], out.all]) {
      if (l != null && l >= 1 && l <= 5) { mix.byLevel[l - 1] += r.count; mix.known += r.count; }
      else mix.unknown += r.count;
    }
  }
  return out;
}

/** A level's share of the known-level sites, as a percentage (0 when none). */
export function levelPct(mix: LevelMix, level: number): number {
  return mix.known > 0 ? (mix.byLevel[level - 1] / mix.known) * 100 : 0;
}
