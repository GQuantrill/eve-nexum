// System intel: who lives in a system, what they fly and when it's busy, read
// out of its recent killmails. The killmails come in whole (every attacker), so
// this is the one place that looks past the final blow.
//
// analyseKills() is pure and does the counting; describeTypes() names the
// hulls from the SDE. The route (routes/killboard.ts) fetches the kills and
// caches the result.
import { db } from '../db.js';

/** A killmail as ESI gives it, plus zKill's flags. */
export interface IntelKill {
  killmail_id:   number;
  killmail_time: string;
  victim: {
    character_id?:   number;
    corporation_id?: number;
    alliance_id?:    number;
    ship_type_id:    number;
  };
  attackers: Array<{
    character_id?:   number;
    corporation_id?: number;
    alliance_id?:    number;
    ship_type_id?:   number;
    final_blow:      boolean;
  }>;
  zkb: { totalValue: number; solo: boolean; npc: boolean };
}

export type IntelProfile = 'pvp' | 'pve' | 'none';
export type IntelZone = 'eu' | 'us' | 'au';

export interface IntelResident {
  corporationId:  number;
  allianceId:     number | null;
  structuresLost: number;
  shipsLost:      number;
  kills:          number;
  days:           number;
}

export interface IntelAnalysis {
  analysed:  number;
  npcPct:    number;
  soloPct:   number;
  profile:   IntelProfile;
  residents: IntelResident[];
  /** Hull type id -> distinct resident pilots seen in it. */
  fleet:     Array<{ typeId: number; pilots: number }>;
  top: {
    characters:   Array<{ id: number; kills: number }>;
    corporations: Array<{ id: number; kills: number }>;
    alliances:    Array<{ id: number; kills: number }>;
  };
}

/** NPC corporations (the rats' own, and the starter corps) sit in this id
 *  range; they're never anyone's residents. */
export function isNpcCorp(id: number | undefined | null): boolean {
  return !!id && id >= 1_000_000 && id < 2_000_000;
}

// Capsules never make a fleet composition.
const CAPSULES = new Set([670, 33328]);

const RESIDENTS_SHOWN = 5;
const FLEET_SHOWN = 8;
const TOP_SHOWN = 10;

/**
 * Count up a system's kills.
 *
 * Residents: player corps that lose structures there, or turn up (killing or
 * dying) on at least two different days. A roaming gang passing through once
 * isn't a resident however many kills it scored. Most days seen ranks first,
 * then structures lost, then everything else.
 *
 * `isShip` says whether a type id is a ship (not a structure, drone or
 * deployable), for the fleet composition; without an SDE it can say true for
 * everything and the list is just less tidy.
 */
export function analyseKills(kills: IntelKill[], isShip: (typeId: number) => boolean = () => true): IntelAnalysis {
  const n = kills.length;
  let npc = 0, solo = 0;

  type Acc = IntelResident & { dates: Set<string> };
  const corps = new Map<number, Acc>();
  const corp = (id: number, allianceId: number | undefined): Acc => {
    let c = corps.get(id);
    if (!c) {
      c = { corporationId: id, allianceId: allianceId ?? null, structuresLost: 0, shipsLost: 0, kills: 0, days: 0, dates: new Set() };
      corps.set(id, c);
    }
    if (allianceId && !c.allianceId) c.allianceId = allianceId;
    return c;
  };
  const topChar = new Map<number, number>();
  const topCorp = new Map<number, number>();
  const topAlli = new Map<number, number>();
  const bump = (m: Map<number, number>, id: number | undefined) => { if (id) m.set(id, (m.get(id) ?? 0) + 1); };

  for (const k of kills) {
    if (k.zkb.npc) npc++;
    if (k.zkb.solo) solo++;
    const day = k.killmail_time.slice(0, 10);

    const v = k.victim;
    if (v.corporation_id && !isNpcCorp(v.corporation_id)) {
      const c = corp(v.corporation_id, v.alliance_id);
      // No pilot on the mail: an anchored structure (citadel, tower, customs
      // office). Deployables like a tractor unit still name their owner.
      if (v.character_id) c.shipsLost++; else c.structuresLost++;
      c.dates.add(day);
    }

    // Each attacker side counts once per kill, however many pilots it brought.
    const seenCorp = new Set<number>(), seenChar = new Set<number>(), seenAlli = new Set<number>();
    for (const a of k.attackers) {
      if (a.character_id && !seenChar.has(a.character_id)) { seenChar.add(a.character_id); bump(topChar, a.character_id); }
      if (a.alliance_id && !seenAlli.has(a.alliance_id)) { seenAlli.add(a.alliance_id); bump(topAlli, a.alliance_id); }
      if (!a.corporation_id || isNpcCorp(a.corporation_id) || seenCorp.has(a.corporation_id)) continue;
      seenCorp.add(a.corporation_id);
      bump(topCorp, a.corporation_id);
      const c = corp(a.corporation_id, a.alliance_id);
      c.kills++;
      c.dates.add(day);
    }
  }

  const residents = [...corps.values()]
    .map((c) => ({ ...c, days: c.dates.size }))
    .filter((c) => c.days >= 2 || c.structuresLost > 0)
    .sort((a, b) => b.days - a.days || b.structuresLost - a.structuresLost
      || (b.shipsLost + b.kills) - (a.shipsLost + a.kills) || a.corporationId - b.corporationId)
    .slice(0, RESIDENTS_SHOWN)
    .map(({ dates: _dates, ...r }) => r);

  // What the residents fly: every hull a resident pilot was seen in, on
  // either side of a kill, counted once per pilot.
  const residentIds = new Set(residents.map((r) => r.corporationId));
  const pilotsByHull = new Map<number, Set<number>>();
  const saw = (charId: number | undefined, corpId: number | undefined, typeId: number | undefined) => {
    if (!charId || !typeId || !corpId || !residentIds.has(corpId) || CAPSULES.has(typeId) || !isShip(typeId)) return;
    let s = pilotsByHull.get(typeId);
    if (!s) { s = new Set(); pilotsByHull.set(typeId, s); }
    s.add(charId);
  };
  for (const k of kills) {
    saw(k.victim.character_id, k.victim.corporation_id, k.victim.ship_type_id);
    for (const a of k.attackers) saw(a.character_id, a.corporation_id, a.ship_type_id);
  }
  const fleet = [...pilotsByHull]
    .map(([typeId, s]) => ({ typeId, pilots: s.size }))
    .sort((a, b) => b.pilots - a.pilots || a.typeId - b.typeId)
    .slice(0, FLEET_SHOWN);

  const ranked = (m: Map<number, number>) => [...m]
    .map(([id, kills]) => ({ id, kills }))
    .sort((a, b) => b.kills - a.kills || a.id - b.id)
    .slice(0, TOP_SHOWN);

  return {
    analysed: n,
    npcPct:   n ? Math.round((npc / n) * 100) : 0,
    soloPct:  n ? Math.round((solo / n) * 100) : 0,
    profile:  n === 0 ? 'none' : npc * 2 >= n ? 'pve' : 'pvp',
    residents,
    fleet,
    top: { characters: ranked(topChar), corporations: ranked(topCorp), alliances: ranked(topAlli) },
  };
}

// The three timezone windows (UTC hours), as EVE players usually split them.
const ZONES: Record<IntelZone, number[]> = {
  eu: [14, 15, 16, 17, 18, 19, 20, 21, 22],
  au: [6, 7, 8, 9, 10, 11, 12, 13],
  us: [23, 0, 1, 2, 3, 4, 5],
};

/** The timezone window with the most kills, or null with none at all. Totals
 *  per window are given too; the windows aren't the same length, so the
 *  busiest is judged on kills per hour. */
export function busiestZone(hours: number[]): { zone: IntelZone; counts: Record<IntelZone, number> } | null {
  const counts = { eu: 0, us: 0, au: 0 } as Record<IntelZone, number>;
  for (const z of Object.keys(ZONES) as IntelZone[]) counts[z] = ZONES[z].reduce((s, h) => s + (hours[h] ?? 0), 0);
  let best: IntelZone | null = null;
  for (const z of Object.keys(ZONES) as IntelZone[]) {
    if (counts[z] === 0) continue;
    if (!best || counts[z] / ZONES[z].length > counts[best] / ZONES[best].length) best = z;
  }
  return best ? { zone: best, counts } : null;
}

/** Kills per UTC hour from killmail times. */
export function hoursFromKills(kills: Array<{ killmail_time: string }>): number[] {
  const h = new Array<number>(24).fill(0);
  for (const k of kills) {
    const hour = new Date(k.killmail_time).getUTCHours();
    if (Number.isInteger(hour)) h[hour]++;
  }
  return h;
}

export interface TypeInfo { name: string; group: string; category: number }

/** Names, groups and categories for type ids from the SDE. Empty without one. */
export async function describeTypes(ids: number[]): Promise<Map<number, TypeInfo>> {
  const want = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (want.length === 0) return new Map();
  try {
    const { rows } = await db.query<{ id: number; name: string; group_name: string; category_id: number }>(
      `SELECT t.id, t.name, g.name AS group_name, g.category_id
         FROM item_types t JOIN item_groups g ON g.id = t.group_id
        WHERE t.id = ANY($1::int[])`, [want]);
    return new Map(rows.map((r) => [r.id, { name: r.name, group: r.group_name, category: r.category_id }]));
  } catch {
    return new Map();
  }
}

/** SDE category of ships. */
export const SHIP_CATEGORY = 6;
