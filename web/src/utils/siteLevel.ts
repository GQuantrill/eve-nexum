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
  'central sparking transmitter': 1, 'central survey site': 1,
  'central command center': 3,
  'central data mining site': { wh: 3, null: 4 },
  // Other data sites
  'scc secure key storage': 2,
  'amarr operation center': 3, 'caldari operation center': 3,
  'gallente operation center': 3, 'minmatar operation center': 3,
  // Seasonal event hacking sites: level 2 or 3 by tier and space. Names
  // change each event, so only the ones seen so far.
  'crimson network node': [2, 3], 'crimson network hub': [2, 3],
  'wightstorm comms relay': [2, 3],
  // Rogue drone cache: new, and named inconsistently, so every spelling.
  'fabricated rogue cache': 3, 'fabricated drone cache': 3, 'rogue fabricated cache': 3,
  // Drifter relic site (unguarded).
  'collapsed drifter cache': [2, 3],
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
  // Ore signatures. These three are level 2; any other "Hidden ... Deposit"
  // is 1-2 (see siteLevelLabel).
  'hidden omber deposit': 2, 'hidden gneiss deposit': 2,
  'hidden dark ochre and gneiss deposit': 2,
  // Combat signatures (scanned, not anomalies)
  'observatory infiltration': 2,
  'overmind nursery grove': 3,
  // Unrated complexes ("Angel Hideout", "Guristas Military Complex", ...; the
  // faction drops out of the key). Watch and Vigil are sometimes level 2 in
  // lower-sec systems, hence the range.
  'hideout': 1, 'lookout': 1, 'watch': [1, 2], 'vigil': [1, 2],
  'provisional outpost': 2, 'outpost': 2,
  'minor annex': 2, 'annex': 2,
  'base': 3, 'fortress': 3, 'military complex': 3,
  // Their rogue drone equivalents.
  'haunted yard': 1, 'desolate site': 1, 'chemical yard': [1, 2],
  'rogue trial yard': 2, 'dirty site': 2,
  // Null-sec rogue drone unrated complexes.
  'independence': 1, 'radiance': 2, 'hierarchy': 3, 'infested carrier': [2, 3],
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

/** The level-relevant space for a map system class. */
export function levelSpace(systemClass: string | null | undefined): LevelSpace {
  const c = (systemClass ?? '').trim();
  if (c === 'NS') return 'null';
  if (/^C\d+$/i.test(c) || c === 'Thera' || c === 'Drifter') return 'wh';
  return 'other';
}

// The C3 (level 3) and C4 (level 4) Sleeper sites, for Thera, which has both.
const THERA_SLEEPER: Record<string, number> = {
  'unsecured frontier database': 3, 'unsecured frontier receiver': 3,
  'forgotten frontier quarantine outpost': 3, 'forgotten frontier recursive depot': 3,
  'unsecured frontier digital nexus': 4, 'unsecured frontier trinary hub': 4,
  'forgotten frontier conversion module': 4, 'forgotten frontier evacuation center': 4,
};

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
  if (guristasDetectedCrystal(name)) return 5;
  const l = baseLevel(name, systemClass);
  // A Detected site is its base level or one above: a range, not a number.
  if (l != null && isDetected(name) && l < 5) return null;
  return l;
}

/** The raw name with case and spacing evened out ("Detected" and faction kept). */
function rawName(name: string | null | undefined): string {
  return (name ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** A "Detected" site (a sov hub upgrade spawn) that can be a level harder
 *  to scan than the plain one. Not crystal sites: a Detected crystal is its
 *  plain level, except the Guristas one (level 5, below). */
function isDetected(name: string | null | undefined): boolean {
  const raw = rawName(name);
  return raw.startsWith('detected ') && !raw.includes('crystal');
}

/** Quirk: a "Detected" Guristas crystal site is level 5, wherever it is. Only
 *  Guristas, only crystals, only the Detected ones -- checked on the raw name,
 *  as siteKey drops both "Detected" and the faction. */
function guristasDetectedCrystal(name: string | null | undefined): boolean {
  const raw = rawName(name);
  return raw.startsWith('detected ') && /\bguristas?\b/.test(raw) && raw.includes('crystal');
}

/** The level of the plain site, ignoring "Detected". */
function baseLevel(name: string | null | undefined, systemClass?: string | null): number | null {
  const key = siteKey(name);
  // Ghost sites (any "... Covert Research Facility") are level 3 everywhere.
  if (key.endsWith('covert research facility')) return 3;
  // Digital chemical labs (Digital Matrix, Network, Complex, Plexus,
  // Convolution, Circuitry, Compound, Tessellation) are all level 4.
  if (/^digital (?:matrix|network|complex|plexus|convolution|circuitry|compound|tessellation)\b/.test(key)) return 4;
  // AEGIS data sites (Secure Transfer Facility, Capital Ship Security
  // Facility, ...) are all level 3, wherever they spawn.
  if (key.startsWith('aegis ')) return 3;
  // Wormhole Sleeper sites ("Unsecured ..." data, "Forgotten ..." relic)
  // go by the hole's class: level 3 in C1-C3, level 4 in C4-C6.
  // (Only Perimeter/Frontier/Core: "Forgotten Nebula" is a gas site.)
  // C13 (shattered, small-ship) holes spawn the C1-C3 kinds: level 3. Thera
  // spawns the C3 and C4 kinds, so there the name says which.
  if (/^(?:unsecured|forgotten) (?:perimeter|frontier|core) /.test(key)) {
    const c = whClass(systemClass);
    if (c === 13) return 3;
    if (c === 12 || (systemClass ?? '').trim() === 'Thera') return THERA_SLEEPER[key] ?? null;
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
  const key = siteKey(name);
  const range = LEVELS[key];
  if (Array.isArray(range)) return `${range[0]}-${range[1]}`;
  // Hidden ore deposits not named above are level 1 or 2.
  if (range == null && /^hidden .+ deposit$/.test(key)) return '1-2';
  if (guristasDetectedCrystal(name)) return '5';
  const l = baseLevel(name, systemClass);
  if (l == null) return null;
  // Detected: the base level, or one above it.
  if (isDetected(name) && l < 5) return `${l}-${l + 1}`;
  return String(l);
}
