// Cold and hot mass of a pasted EFT fit (the format EVE's fitting window and
// pyfa copy), worked out from CCP's ship and module data:
//   - armor plates add their mass all the time;
//   - an afterburner or microwarpdrive adds its mass only while running (hot),
//     and only one runs at a time, so the heaviest one counts;
//   - a Higgs Anchor rig then raises the whole mass by its percentage.
// Names may be in English or any EVE client language (aliases).
// Skills that cut plate mass are left out, so a plated fit may come out a
// little heavier than it is: the safe side for rolling.

export interface ModMass { add?: number; prop?: true; pct?: number }
export interface ShipMassTable {
  ships: Record<string, number>;
  mods: Record<string, ModMass>;
  /** Other-language names, lower-cased, to the English name. */
  aliases?: Record<string, string>;
}

export type FitMass =
  | { ok: true; hull: string; fitName: string; coldKg: number; hotKg: number; prop: boolean; higgs: boolean }
  | { ok: false; error: 'noHeader' | 'unknownShip'; hull?: string };

// Lower-cased name, in English or any client language, to the English key.
const lower = (table: Record<string, unknown>, aliases: Record<string, string>) => {
  const m = new Map<string, string>();
  for (const [alias, en] of Object.entries(aliases)) if (en in table) m.set(alias, en);
  for (const k of Object.keys(table)) m.set(k.toLowerCase(), k);
  return m;
};
const indexCache = new WeakMap<ShipMassTable, { ships: Map<string, string>; mods: Map<string, string> }>();
function index(t: ShipMassTable) {
  let i = indexCache.get(t);
  if (!i) { i = { ships: lower(t.ships, t.aliases ?? {}), mods: lower(t.mods, t.aliases ?? {}) }; indexCache.set(t, i); }
  return i;
}

export function fitMass(text: string, table: ShipMassTable): FitMass {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const head = lines.findIndex((l) => /^\[[^\]]+\]$/.test(l) && !/^\[empty /i.test(l));
  if (head < 0) return { ok: false, error: 'noHeader' };
  const inner = lines[head].slice(1, -1);
  const comma = inner.indexOf(',');
  const hullIn = (comma < 0 ? inner : inner.slice(0, comma)).trim();
  const fitName = comma < 0 ? '' : inner.slice(comma + 1).trim();
  const idx = index(table);
  const hull = idx.ships.get(hullIn.toLowerCase());
  if (!hull) return { ok: false, error: 'unknownShip', hull: hullIn };

  let base = table.ships[hull];
  let propAdd = 0;
  let pct = 1;
  let higgs = false;
  for (const raw of lines.slice(head + 1)) {
    if (raw.startsWith('[')) continue;                 // [Empty High slot] etc.
    if (/\sx\d+$/i.test(raw)) continue;                // drones and cargo carry no mass
    const offline = /\/offline$/i.test(raw);
    const name = raw.replace(/\s*\/offline$/i, '').split(',')[0].trim();
    const key = idx.mods.get(name.toLowerCase());
    if (!key) continue;
    const m = table.mods[key];
    if (m.add) {
      if (m.prop) { if (!offline) propAdd = Math.max(propAdd, m.add); }
      else base += m.add;
    }
    if (m.pct) { pct *= 1 + m.pct / 100; higgs = true; }
  }
  return {
    ok: true, hull, fitName,
    coldKg: Math.round(base * pct),
    hotKg: Math.round((base + propAdd) * pct),
    prop: propAdd > 0,
    higgs,
  };
}
