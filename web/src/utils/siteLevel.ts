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
  'local data mining site': [1, 2],
  // Data: low-sec. EVE University lists "Regional Data Mining Site" at both
  // III and IV; in play it's level 2, sometimes 3 in deep low-sec.
  'regional data fortress': 1, 'regional mainframe': 1,
  'regional command center': 2, 'regional data processing center': 2,
  'regional data terminal': 3, 'regional data mining site': [2, 3],
  'regional backup server': 4, 'regional secure server': 4,
  // Data: null-sec and wormholes
  // Survey Site: level 2 in play (EVE University says 1).
  'central sparking transmitter': 1, 'central survey site': 2,
  'central command center': 3,
  'central data mining site': { wh: 3, null: 4 },
  // Other data sites
  'scc secure key storage': 2,
  'amarr operation center': 3, 'caldari operation center': 3,
  'gallente operation center': 3, 'minmatar operation center': 3,
  // Seasonal event hacking sites: level 2 or 3 by tier and space. Names
  // change each event, so only the ones seen so far.
  'crimson network node': [2, 3], 'crimson network hub': [2, 3],
  // Wightstorm: both levelled in play.
  'wightstorm comms relay': 3, 'wightstorm crypto facility': 4,
  // Rogue drone cache: new, and named inconsistently, so every spelling.
  'fabricated rogue cache': 3, 'fabricated drone cache': 3, 'rogue fabricated cache': 3,
  // Sites first met in play, levelled as they're found (combat unless noted).
  'rampant drone fabricator': 2,
  'deepflow rift': 1,
  'minecore harvester depot': 2,
  'ancient ruins': 3,
  // Data site in shattered holes only.
  'the silent battleground': 5,
  // Drifter relic site (unguarded): level 3 wherever it's found.
  'collapsed drifter cache': 3,
  // Sleeper caches (k-space)
  'limited sleeper cache': 4, 'standard sleeper cache': 4, 'superior sleeper cache': 5,
  // Gas signatures. Booster gas nebulae (k-space): Mykoserocin are level 1-2,
  // Cytoserocin 3-4. Wormhole fullerite reservoirs are 1-2, except the C5/C6
  // Core ones at 3. Chemical labs scan as gas but are combat sites: 2-3.
  'sister nebula': [1, 2], 'helix nebula': [1, 2], 'wild nebula': [1, 2],
  'blackeye nebula': [1, 2], 'sunspark nebula': [1, 2],
  'diablo nebula': [1, 2], 'smoking nebula': [1, 2], 'ring nebula': [1, 2],
  'calabash nebula': [1, 2], 'glass nebula': [1, 2], 'bright nebula': [1, 2],
  'sparking nebula': [1, 2], 'ghost nebula': [1, 2],
  'flame nebula': [1, 2], 'pipe nebula': [1, 2],
  // Eagle: level 3 in play, above the rest of its group.
  'eagle nebula': 3,
  // Cheetah: level 2 in play, below the rest of its group.
  'cheetah nebula': 2,
  'emerald nebula': [3, 4],
  // Duo: level 3 in play, the low end of its group.
  'duo nebula': 3,
  // Leopard: level 4 in play.
  'leopard nebula': 4,
  // Frentix production facility: a gas site, level 4 in play.
  'pdw-09fx frentix production facility': 4,
  'crimson nebula': [3, 4],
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
  // Cardinal, Red Dragonfly and Rimy: level 4 in play.
  'cardinal nebula': 4, 'red dragonfly nebula': 4, 'rimy nebula': 4,
  'wispy nebula': [3, 4],
  // Barren, Token, Minor and Ordinary: level 1 in play.
  'barren perimeter reservoir': 1, 'token perimeter reservoir': 1,
  'minor perimeter reservoir': 1, 'ordinary perimeter reservoir': 1,
  // Spelt both ways in the community lists. Level 1 in play.
  'sizable perimeter reservoir': 1, 'sizeable perimeter reservoir': 1,
  'bountiful frontier reservoir': [1, 2], 'vast frontier reservoir': [1, 2],
  'instrumental core reservoir': 3, 'vital core reservoir': 3,
  // Chemical Lab (any faction): level 3 in play.
  'chemical lab': 3,
  // Ore signatures. These three are level 2; any other "Hidden ... Deposit"
  // is 1-2 (see siteLevelLabel).
  'hidden omber deposit': 2, 'hidden gneiss deposit': 2,
  'hidden dark ochre and gneiss deposit': 2,
  // Combat signatures (scanned, not anomalies)
  'observatory infiltration': 2,
  'overmind nursery grove': 3,
  // Unrated complexes ("Angel Hideout", "Guristas Military Complex", ...; the
  // faction drops out of the key). Watch is sometimes level 2 in lower-sec
  // systems, hence the range. Vigil (any faction): level 3 in play.
  'hideout': 1, 'lookout': 1, 'watch': [1, 2], 'vigil': 3,
  'provisional outpost': 2, 'outpost': 2,
  'minor annex': 2, 'annex': 2,
  // Base (any faction): level 1 in play (listed at 3). Fortress (any
  // faction; reported as Angel): level 1 in play (listed at 3). Military
  // Complex (any faction): level 2 in play (listed at 3). Provincial HQ (any
  // faction): level 3 in play.
  'base': 1, 'fortress': 1, 'military complex': 2, 'provincial hq': 3,
  // Their rogue drone equivalents.
  'haunted yard': 1, 'desolate site': 1, 'chemical yard': [1, 2],
  'rogue trial yard': 2, 'dirty site': 2,
  // Null-sec rogue drone unrated complexes.
  // Radiance: level 1 in play (listed at 2).
  'independence': 1, 'radiance': 1, 'hierarchy': 3, 'infested carrier': [2, 3],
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

// DED complexes (combat signatures), by rating: 1-4/10 are level 1, 5-6/10
// level 2, 7/10 and up level 3. Written as the full in-game names and keyed
// through siteKey, so faction variants fold together the same way.
const DED: Array<[string, Level]> = [
  // 1/10
  ['Minmatar Contracted Bio-Farm', 1], ['Old Meanie - Cultivation Center', 1],
  ['Pith Robux Asteroid Mining & Co.', 1], ['Sansha Military Outpost', 1],
  ['Serpentis Drug Outlet', 1],
  // 2/10
  ['Angel Creo-Corp Mining', 1], ['Blood Raider Human Farm', 1],
  ['Pith Merchant Depot', 1], ['Sansha Acclimatization Facility', 1],
  ['Serpentis Live Cargo Distribution Facilities', 1],
  ['Rogue Drone Infestation Sprout', 1],
  // 3/10
  ['Angel Repurposed Outpost', 1], ['Blood Raider Intelligence Collection Point', 1],
  ['Guristas Guerilla Grounds', 1], ["Sansha's Command Relay Outpost", 1],
  ['Serpentis Narcotic Warehouses', 1], ['Rogue Drone Asteroid Infestation', 1],
  // 4/10
  ['Angel Cartel Occupied Mining Colony', 1], ['Mul-Zatah Monastery', 1],
  ['Guristas Scout Outpost', 1], ["Sansha's Nation Occupied Mining Colony", 1],
  ['Serpentis Phi-Outpost', 1],
  // 5/10
  ["Angel's Red Light District", 2], ['Blood Raider Psychotropics Depot', 2],
  ['Guristas Hallucinogen Supply Waypoint', 2],
  ["Sansha's Nation Neural Paralytic Facility", 2],
  ['Serpentis Corporation Hydroponics Site', 2],
  // 6/10
  ['Angel Mineral Acquisition Outpost', 2], ['Crimson Hand Supply Depot', 2],
  ['Guristas Troop Reinvigoration Camp', 2], ['Sansha War Supply Complex', 2],
  ['Serpentis Logistical Outpost', 2],
  // 7/10
  ['Angel Military Operations Complex', 3], ['Blood Raider Coordination Center', 3],
  ['Gurista Military Operations Complex', 3], ['Sansha Military Operations Complex', 3],
  ['Serpentis Paramilitary Complex', 3],
  // 8/10
  ['Cartel Prisoner Retention', 3], ['Blood Raider Prison Camp', 3],
  ["Pith's Penal Complex", 3], ['Sansha Prison Camp', 3], ['Serpentis Prison Camp', 3],
  // 10/10
  ['Angel Cartel Naval Shipyard', 3], ['Blood Raider Naval Shipyard', 3],
  ['The Maze', 3], ['Centus Assembly T.P. Co.', 3], ['Serpentis Fleet Shipyard', 3],
  // Outgrowth Rogue Drone Hive comes as both a 5/10 and a 10/10 under the
  // same name, so it's either level.
  ['Outgrowth Rogue Drone Hive', [2, 3]],
];
for (const [n, l] of DED) LEVELS[siteKey(n)] = l;

// Kinds with a known level in wormhole space only, as met in play. They win
// over LEVELS there; anywhere else LEVELS still applies.
// None at present (the Collapsed Drifter Cache was here before it was
// confirmed level 3 everywhere).
const IN_WH: Record<string, number> = {};

/** The kind's level when it's in a hole and listed in IN_WH, else null. */
function inWh(key: string, systemClass: string | null | undefined): number | null {
  return levelSpace(systemClass) === 'wh' ? (IN_WH[key] ?? null) : null;
}

/** The level-relevant space for a map system class. */
export function levelSpace(systemClass: string | null | undefined): LevelSpace {
  const c = (systemClass ?? '').trim();
  if (c === 'NS') return 'null';
  if (/^C\d+$/i.test(c) || c === 'Thera' || c === 'Drifter') return 'wh';
  return 'other';
}

/**
 * The site's scanning difficulty level (1-5), or null when it isn't known.
 * `systemClass` is the map system's class (C3, NS, HS, ...): a few kinds
 * depend on where they are, and without it those have no level.
 */
export function siteLevel(name: string | null | undefined, systemClass?: string | null): number | null {
  // A Detected site is the same level as the plain one, bar this quirk.
  if (guristasDetectedCrystal(name)) return 5;
  return baseLevel(name, systemClass);
}

/** The raw name with case and spacing evened out ("Detected" and faction kept). */
function rawName(name: string | null | undefined): string {
  return (name ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Quirk: a "Detected" Guristas crystal site is level 5, wherever it is. Only
 *  Guristas, only crystals, only the Detected ones -- checked on the raw name,
 *  as siteKey drops both "Detected" and the faction. */
function guristasDetectedCrystal(name: string | null | undefined): boolean {
  const raw = rawName(name);
  return raw.startsWith('detected ') && /\bguristas?\b/.test(raw) && raw.includes('crystal');
}

/** The site's level from its name (siteKey drops "Detected"). */
function baseLevel(name: string | null | undefined, systemClass?: string | null): number | null {
  const key = siteKey(name);
  // Ghost sites (any "... Covert Research Facility") are level 3 everywhere.
  if (key.endsWith('covert research facility')) return 3;
  // Digital chemical labs (Digital Network, Complex, Plexus, Convolution,
  // Compound, Tessellation) are level 4; Digital Matrix and Digital Circuitry
  // are level 3 in play.
  if (/^digital (?:matrix|circuitry)\b/.test(key)) return 3;
  if (/^digital (?:network|complex|plexus|convolution|compound|tessellation)\b/.test(key)) return 4;
  // AEGIS data sites (Secure Transfer Facility, Capital Ship Security
  // Facility, ...) are all level 3, wherever they spawn.
  if (key.startsWith('aegis ')) return 3;
  // Wormhole Sleeper sites ("Unsecured ..." data, "Forgotten ..." relic)
  // are level 3 in every hole -- C1-C6, C13, Thera. (Only Perimeter/
  // Frontier/Core: "Forgotten Nebula" is a gas site.) Outside wormhole
  // space they don't spawn, so no guess.
  if (/^(?:unsecured|forgotten) (?:perimeter|frontier|core) /.test(key)) {
    return levelSpace(systemClass) === 'wh' ? 3 : null;
  }
  const wh = inWh(key, systemClass);
  if (wh != null) return wh;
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
  const key = siteKey(name);
  const wh = inWh(key, systemClass);
  if (wh != null) return String(wh);
  const range = LEVELS[key];
  if (Array.isArray(range)) return `${range[0]}-${range[1]}`;
  // Hidden ore deposits not named above are level 1 or 2.
  if (range == null && /^hidden .+ deposit$/.test(key)) return '1-2';
  const l = siteLevel(name, systemClass);
  return l == null ? null : String(l);
}
