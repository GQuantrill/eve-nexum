import type { SigType } from '../types';

// The probe scanner's group and type columns come out in the client's
// language, so a scan pasted from a German, French, Russian or Chinese client
// read every row as "unknown" (#816). These are the names each client shows,
// lowercased; English first. Taken from the other mappers that read the same
// paste (Pathfinder, Tripwire, Wanderer), which agree on them, and the Chinese
// from Pathfinder's table and the report itself.
//
// Spanish, Japanese and Korean are from scans taken in those clients. The
// ones not here yet (Spanish and Japanese ore, Korean gas and ore: no sample,
// and the SDE doesn't carry them) are worked out by siteKind below.

/** The scanner's type column (a signature's or anomaly's site kind). */
export const SITE_GROUPS: Readonly<Record<string, SigType>> = {
  // English
  'combat site': 'combat', 'relic site': 'relic', 'data site': 'data',
  'gas site': 'gas', 'ore site': 'ore', 'wormhole': 'wormhole',
  // German
  'kampfgebiet': 'combat', 'reliktgebiet': 'relic', 'datengebiet': 'data',
  'gasgebiet': 'gas', 'mineraliengebiet': 'ore', 'wurmloch': 'wormhole',
  // French
  'site de combat': 'combat', 'site de reliques': 'relic', 'site de données': 'data',
  'site de collecte de gaz': 'gas', 'site de minerai': 'ore', 'trou de ver': 'wormhole',
  // Russian
  'боевой район': 'combat', 'археологический район': 'relic', 'информационный район': 'data',
  'газовый район': 'gas', 'астероидный район': 'ore', 'червоточина': 'wormhole',
  // Chinese
  '战斗地点': 'combat', '遗迹地点': 'relic', '数据地点': 'data',
  '气云地点': 'gas', '矿石地点': 'ore', '虫洞': 'wormhole',
  // Spanish
  'zona de combate': 'combat', 'zona de reliquias': 'relic', 'zona de datos': 'data',
  'zona de gas': 'gas', 'agujero de gusano': 'wormhole',
  // Japanese
  '戦闘サイト': 'combat', '遺物サイト': 'relic', 'データサイト': 'data', 'ガスサイト': 'gas',
  'ワームホール': 'wormhole',
  // Korean
  '전투 사이트': 'combat', '유물 사이트': 'relic', '데이터 사이트': 'data', '웜홀': 'wormhole',
};

/** The scanner's group column for an anomaly ("Cosmic Anomaly"). Rows with
 *  it go to the anomaly list, every other row to the signature list. Every
 *  client language's name, from the SDE (groups.yaml, group 885; #828). */
export const ANOM_GROUPS: ReadonlySet<string> = new Set([
  'cosmic anomaly', 'kosmische anomalie', 'anomalie cosmique', 'космическая аномалия',
  'anomalía cósmica', '宇宙の特異点', '코즈믹 어노말리', '异常空间',
]);

/** A signature row's site kind from its type column. A kind we don't know
 *  the name of can only be one of the few we have no sample for -- every
 *  client language's combat, relic, data and wormhole are above, and gas in
 *  all but Korean. So it's gas when it says so (ガス, 가스), and
 *  otherwise ore. A blank type (not yet scanned far enough) is unknown. */
export function siteKind(group: string): SigType {
  if (!group) return 'unknown';
  const known = SITE_GROUPS[group];
  if (known) return known;
  return /ガス|가스/.test(group) ? 'gas' : 'ore';
}

/** A scanner column, as the tables above key it. */
export const scanKey = (cell: string | undefined): string => (cell ?? '').trim().toLowerCase();
