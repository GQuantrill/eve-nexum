// Scanning difficulty ("Level I-V") of a pirate relic or data site, from its
// name. Not in CCP's data (SDE or ESI), so this is EVE University's list of
// data and relic sites (wiki.eveuniversity.org/List_of_data_and_relic_sites),
// as of 2026-12. Community-kept: expect to correct it rather than to find it
// wrong never.
//
// The level belongs to the site kind, not the faction: "Ruined Sansha Crystal
// Quarry" and "Ruined Guristas Crystal Quarry" are the same level. Two kinds
// depend on where they spawn (one level lower in wormhole space than in null).
// Anything not on the list -- event sites, a typo -- has no level,
// never a guess.

/** Where a site is, as far as its level cares. */
export type LevelSpace = 'wh' | 'null' | 'other';

// A number; a pair for a kind whose level depends on wormhole vs null space;
// or a [low, high] range for a kind listed at either of two levels.
type Level = number | { wh: number; null: number } | [number, number];

const LEVELS: Record<string, Level> = {
  // Relic: high-sec
  'crumbling antiquated outpost': 1, 'crumbling excavation': 1,
  'crumbling crystal quarry': 2, 'crumbling solar harvesters': 2,
  'crumbling explosive debris': 3, 'crumbling stone formation': 3,
  'crumbling abandoned colony': 4, 'crumbling mining installation': 4,
  // Relic: low-sec
  'decayed excavation': 1, 'decayed particle accelerator': 1,
  'decayed collision site': 2, 'decayed mass grave': 2,
  'decayed lone vessel': 3, 'decayed rock formation': 3,
  'decayed mining installation': 4, 'decayed quarry': 4,
  // Relic: null-sec and wormholes
  'ruined monument site': 1, 'ruined temple site': 2, 'ruined science outpost': 3,
  'ruined crystal quarry': { wh: 3, null: 4 },
  // Data: high-sec
  'local mainframe': 1, 'local virus test site': 1,
  'local data processing center': 2, 'local shattered life-support unit': 2,
  'local data terminal': 3, 'local production installation': 3,
  'local backup server': 4, 'local minor shipyard': 4,
  // Data: low-sec. "Regional Data Mining Site" is listed at both III and IV
  // with nothing in the name to tell them apart, so it's left out.
  'regional data fortress': 1, 'regional mainframe': 1,
  'regional command center': 2, 'regional data processing center': 2,
  'regional data terminal': 3,
  'regional backup server': 4, 'regional secure server': 4,
  // Data: null-sec and wormholes
  'central sparking transmitter': 1, 'central survey site': 1,
  'central command center': 3,
  'central data mining site': { wh: 3, null: 4 },
  // Sleeper caches (k-space)
  'limited sleeper cache': 4, 'standard sleeper cache': 4, 'superior sleeper cache': 5,
  // Gas signatures. Booster gas nebulae (k-space): Mykoserocin are level 1-2,
  // Cytoserocin 3-4. Wormhole fullerite reservoirs are 1-2, except the C5/C6
  // Core ones at 3. Chemical labs scan as gas but are combat sites: 2-3.
  'sister nebula': [1, 2], 'helix nebula': [1, 2], 'wild nebula': [1, 2],
  'blackeye nebula': [1, 2], 'sunspark nebula': [1, 2],
  'diablo nebula': [1, 2], 'smoking nebula': [1, 2], 'ring nebula': [1, 2],
  'calabash nebula': [1, 2], 'glass nebula': [1, 2], 'bright nebula': [1, 2],
  'sparking nebula': [1, 2], 'ghost nebula': [1, 2], 'eagle nebula': [1, 2],
  'flame nebula': [1, 2], 'pipe nebula': [1, 2],
  'emerald nebula': [3, 4], 'cheetah nebula': [3, 4], 'duo nebula': [3, 4],
  'leopard nebula': [3, 4], 'rimy nebula': [3, 4], 'crimson nebula': [3, 4],
  'cobra nebula': [3, 4], 'crab spider nebula': [3, 4],
  'hazy nebula': [3, 4], 'hidden nebula': [3, 4], 'whirling nebula': [3, 4],
  'bandit nebula': [3, 4], 'fluttering nebula': [3, 4],
  'rocky nebula': [3, 4], 'dewy nebula': [3, 4], 'foggy nebula': [3, 4],
  'shimmering nebula': [3, 4], 'spacious nebula': [3, 4],
  'profiteer nebula': [3, 4], 'moth nebula': [3, 4], 'swarm nebula': [3, 4],
  'lion nebula': [3, 4], 'shiny nebula': [3, 4], 'gaseous nebula': [3, 4],
  'phoenix nebula': [3, 4], 'flowing nebula': [3, 4], 'thick nebula': [3, 4],
  'diamond nebula': [3, 4], 'massive nebula': [3, 4],
  'peacock nebula': [3, 4], 'forgotten nebula': [3, 4],
  'frosty nebula': [3, 4], 'goose nebula': [3, 4], 'icy nebula': [3, 4],
  'pale nebula': [3, 4], 'polar bear nebula': [3, 4],
  'rapture nebula': [3, 4], 'crystal nebula': [3, 4],
  'snowy owl nebula': [3, 4], 'arctic fox nebula': [3, 4],
  'glistening nebula': [3, 4], 'murky nebula': [3, 4],
  'saintly nebula': [3, 4], 'boisterous nebula': [3, 4],
  'cardinal nebula': [3, 4], 'red dragonfly nebula': [3, 4],
  'wispy nebula': [3, 4],
  'barren perimeter reservoir': [1, 2], 'token perimeter reservoir': [1, 2],
  'minor perimeter reservoir': [1, 2], 'ordinary perimeter reservoir': [1, 2],
  // Spelt both ways in the community lists.
  'sizable perimeter reservoir': [1, 2], 'sizeable perimeter reservoir': [1, 2],
  'bountiful frontier reservoir': [1, 2], 'vast frontier reservoir': [1, 2],
  'instrumental core reservoir': 3, 'vital core reservoir': 3,
  'chemical lab': [2, 3],
  // Combat signatures (scanned, not anomalies)
  'observatory infiltration': 2,
  // Rogue drone data sites (drone regions). Some are listed at either of two
  // levels with nothing in the name to tell which, so they show the range.
  'abandoned research complex da005': 1,
  'abandoned research complex da015': 2,
  'abandoned research complex da025': 3,
  'abandoned research complex dc007': 1,
  'abandoned research complex dc035': [2, 3],
  'abandoned research complex dg003': [1, 2],
  'abandoned research complex dg018': [2, 3],
  'abandoned research complex dm083': [2, 3],
};

// Longest first, so "Blood Raiders" goes before "Blood Raider".
const FACTIONS = [
  'blood raiders', 'blood raider', 'rogue drones', 'rogue drone',
  "sansha's", 'sanshas', 'sansha', 'guristas', 'gurista',
  'serpentis', 'angels', 'angel',
];
const FACTION_RE = new RegExp(`\\b(?:${FACTIONS.join('|')})(?=\\s|$)`, 'gi');

/** A site name with case, spacing, "Detected" and the faction evened out. */
export function siteKey(name: string | null | undefined): string {
  const s = (name ?? '').replace(/\s+/g, ' ').trim().replace(/^detected\s+/i, '');
  const stripped = s.replace(FACTION_RE, ' ').replace(/\s+/g, ' ').trim();
  return (stripped || s).toLowerCase();
}

/** The level-relevant space for a map system class. */
export function levelSpace(systemClass: string | null | undefined): LevelSpace {
  const c = (systemClass ?? '').trim();
  if (c === 'NS') return 'null';
  if (/^C\d+$/i.test(c) || c === 'Thera' || c === 'Drifter') return 'wh';
  return 'other';
}

/** A wormhole class number (C1 -> 1), or null for anything else. */
function whClass(systemClass: string | null | undefined): number | null {
  const m = /^C(\d+)$/i.exec((systemClass ?? '').trim());
  return m ? Number(m[1]) : null;
}

/**
 * The site's scanning difficulty level (1-5), or null when it isn't known.
 * `systemClass` is the map system's class (C3, NS, HS, ...): a few kinds
 * depend on where they are, and without it those have no level.
 */
export function siteLevel(name: string | null | undefined, systemClass?: string | null): number | null {
  // Quirk: a "Detected" Guristas crystal site is level 5, wherever it is.
  // Only Guristas, only crystals, only the Detected ones -- checked on the
  // raw name, as siteKey drops both "Detected" and the faction.
  const raw = (name ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (raw.startsWith('detected ') && /\bguristas?\b/.test(raw) && raw.includes('crystal')) return 5;
  const key = siteKey(name);
  // Ghost sites (any "... Covert Research Facility") are level 3 everywhere.
  if (key.endsWith('covert research facility')) return 3;
  // AEGIS data sites (Secure Transfer Facility, Capital Ship Security
  // Facility, ...) are all level 3, wherever they spawn.
  if (key.startsWith('aegis ')) return 3;
  // Wormhole Sleeper sites ("Unsecured ..." data, "Forgotten ..." relic)
  // go by the hole's class: level 3 in C1-C3, level 4 in C4-C6.
  // (Only Perimeter/Frontier/Core: "Forgotten Nebula" is a gas site.)
  if (/^(?:unsecured|forgotten) (?:perimeter|frontier|core) /.test(key)) {
    const c = whClass(systemClass);
    if (c == null || c < 1 || c > 6) return null;
    return c <= 3 ? 3 : 4;
  }
  const l = LEVELS[key];
  if (l == null || Array.isArray(l)) return null;
  if (typeof l === 'number') return l;
  const space = levelSpace(systemClass);
  return space === 'wh' ? l.wh : space === 'null' ? l.null : null;
}

/**
 * The level as shown in the Lvl column: "3", or "2-3" for a kind listed at
 * either of two levels, or null when there's nothing to show.
 */
export function siteLevelLabel(name: string | null | undefined, systemClass?: string | null): string | null {
  const range = LEVELS[siteKey(name)];
  if (Array.isArray(range)) return `${range[0]}-${range[1]}`;
  const l = siteLevel(name, systemClass);
  return l == null ? null : String(l);
}
