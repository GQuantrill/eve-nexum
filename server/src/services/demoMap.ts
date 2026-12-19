import { randomUUID } from 'node:crypto';
import { db } from '../db.js';

// First-login starter map: a scanned home chain, so new pilots land on something
// readable instead of a blank canvas. It's the chain in the help page's pictures
// and (minus the signatures) the homepage's demo, web/src/components/ui/DemoMap.tsx:
//
//   Home (C2) --O477-- 1 J143513 (C3) --D845-- 11 Osmon
//        |                    \--K162-- 12 J151520 (C4) --P060-- 121 J115738 (C1) --N110-- 1211 Nourvukaiken
//        |--B274-- 2 Hek
//        \--K162-- 3 J230047 (C5) --M267-- 31 J140050 (C3) --U210-- 311 Tama
//
// Every system is real. Each link is a static of the system it leaves, or a
// K162 whose far side is a type that does lead there: wormholers spot an
// impossible hole at once. Class / effect / statics below are only a fallback:
// seedDemoMap looks each system up in the SDE and uses the live row.
//
// No-op when the user already has any map.
export async function seedDemoMap(userId: number): Promise<void> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // owner_id is taken from the user's account so the starter map is
    // owner-scoped like every other map (the account exists by the time this
    // runs on first login).
    const mapRows = await client.query<{ id: string }>(
      `INSERT INTO maps (user_id, owner_id, name, chain_numbering)
       SELECT $1, (SELECT owner_id FROM users WHERE id = $1), 'Demo Map', TRUE
       WHERE NOT EXISTS (SELECT 1 FROM maps WHERE user_id = $1)
       RETURNING id`,
      [userId],
    );
    if (mapRows.rowCount === 0) {
      await client.query('COMMIT');
      return;
    }
    const mapId = mapRows.rows[0].id;

    interface DemoSystem {
      /** Chain number, or 'home'. */
      key:      string;
      eveId:    number | null;
      name:     string;
      cls:      string;
      effect:   string;
      statics:  string[];
      region:   string | null;
      x:        number;
      y:        number;
    }
    const systems: DemoSystem[] = [
      { key: 'home', eveId: null,     name: 'J211936',      cls: 'C2', effect: 'none',                 statics: ['B274', 'O477'], region: null,          x: 0,    y: 0 },
      { key: '1',    eveId: null,     name: 'J143513',      cls: 'C3', effect: 'cataclysmic_variable', statics: ['D845'],         region: null,          x: 340,  y: -200 },
      { key: '2',    eveId: 30002053, name: 'Hek',          cls: 'HS', effect: 'none',                 statics: [],               region: 'Metropolis',  x: 340,  y: 0 },
      { key: '3',    eveId: null,     name: 'J230047',      cls: 'C5', effect: 'black_hole',           statics: ['M267'],         region: null,          x: 340,  y: 200 },
      { key: '11',   eveId: 30000180, name: 'Osmon',        cls: 'HS', effect: 'none',                 statics: [],               region: 'The Forge',   x: 680,  y: -300 },
      { key: '12',   eveId: null,     name: 'J151520',      cls: 'C4', effect: 'pulsar',               statics: ['X877', 'P060'], region: null,          x: 680,  y: -100 },
      { key: '31',   eveId: null,     name: 'J140050',      cls: 'C3', effect: 'red_giant',            statics: ['U210'],         region: null,          x: 680,  y: 200 },
      { key: '121',  eveId: null,     name: 'J115738',      cls: 'C1', effect: 'pulsar',               statics: ['N110'],         region: null,          x: 1020, y: -100 },
      { key: '311',  eveId: 30002813, name: 'Tama',         cls: 'LS', effect: 'none',                 statics: [],               region: 'The Citadel', x: 1020, y: 200 },
      { key: '1211', eveId: 30001376, name: 'Nourvukaiken', cls: 'HS', effect: 'none',                 statics: [],               region: 'Lonetrek',    x: 1360, y: -100 },
    ];

    // Overlay the SDE's own row for each system, so class / effect / statics and
    // the EVE id are whatever the game actually says. Systems missing from the
    // SDE (not seeded yet) keep the fallback values above.
    const { rows: sde } = await client.query<{
      id: number; name: string; systemClass: string | null; effect: string | null; statics: string[] | null;
    }>(
      `SELECT id, name, class AS "systemClass", effect, statics
         FROM solar_systems WHERE name = ANY($1::text[])`,
      [systems.map((s) => s.name)],
    );
    const sdeByName = new Map(sde.map((r) => [r.name, r]));
    const idOf = new Map<string, string>();
    for (const sys of systems) {
      const row = sdeByName.get(sys.name);
      if (row) {
        sys.eveId = row.id;
        if (row.systemClass) sys.cls = row.systemClass;
        sys.effect = row.effect ?? 'none';
        if (row.statics) sys.statics = row.statics;
      }
      const id = randomUUID();
      idOf.set(sys.key, id);
      const home = sys.key === 'home';
      await client.query(
        `INSERT INTO map_systems
           (id, map_id, eve_system_id, name, system_class, effect, statics, region_name,
            position_x, position_y, status, is_home, locked, notes, alias, chain_label)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'visited',$11,FALSE,'',$12,$13)`,
        [id, mapId, sys.eveId, sys.name, sys.cls, sys.effect, sys.statics, sys.region,
         sys.x, sys.y, home, home ? 'Home' : null, home ? null : sys.key],
      );
    }
    const nameOf = new Map(systems.map((s) => [s.key, s.name]));

    // `age` in minutes: signature rows tint as they get older.
    const addSig = async (sys: string, sigId: string, type: string, age: number, name = '', whType = '', leadsTo = '', mass = '', time = '') => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO map_signatures
           (system_id, sig_id, sig_type, name, wh_type, wh_leads_to, mass_status, time_status, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8, NOW() - make_interval(mins => $9), NOW() - make_interval(mins => $9))
         RETURNING id`,
        [idOf.get(sys), sigId, type, name, whType, leadsTo, mass, time, age],
      );
      return rows[0].id;
    };

    // Each hop, with the signature and hole type seen from either end.
    interface Hop { from: string; to: string; sigs: [string, string]; types: [string, string]; size: string; age: number; mass?: string }
    const hops: Hop[] = [
      { from: 'home', to: '1',    sigs: ['QKV-214', 'BLD-902'], types: ['O477', 'K162'], size: 'large',  age: 200 },
      { from: 'home', to: '2',    sigs: ['ZTR-680', 'HUC-335'], types: ['B274', 'K162'], size: 'large',  age: 1000 },
      { from: 'home', to: '3',    sigs: ['WMA-417', 'PXE-126'], types: ['K162', 'D364'], size: 'large',  age: 60, mass: 'destabilized' },
      { from: '1',    to: '11',   sigs: ['YNS-558', 'CGT-743'], types: ['D845', 'K162'], size: 'xl',     age: 120 },
      { from: '1',    to: '12',   sigs: ['FRO-391', 'JVB-870'], types: ['K162', 'C247'], size: 'large',  age: 90 },
      { from: '12',   to: '121',  sigs: ['LEH-265', 'UDK-614'], types: ['P060', 'K162'], size: 'medium', age: 45 },
      { from: '121',  to: '1211', sigs: ['SWI-109', 'NQA-482'], types: ['N110', 'K162'], size: 'medium', age: 30 },
      { from: '3',    to: '31',   sigs: ['TGF-736', 'OCY-057'], types: ['M267', 'K162'], size: 'large',  age: 50 },
      { from: '31',   to: '311',  sigs: ['RXJ-928', 'AHP-361'], types: ['U210', 'K162'], size: 'large',  age: 20 },
    ];
    for (const h of hops) {
      const mass = h.mass ?? 'moreThan50', time = 'lessThan24h';
      const near = await addSig(h.from, h.sigs[0], 'wormhole', h.age, 'Unstable Wormhole', h.types[0], nameOf.get(h.to), mass, time);
      const far  = await addSig(h.to,   h.sigs[1], 'wormhole', h.age, 'Unstable Wormhole', h.types[1], nameOf.get(h.from), mass, time);
      await client.query(
        `INSERT INTO map_connections
           (id, map_id, source_id, target_id, source_handle, target_handle, connection_type, size, wh_type,
            mass_status, time_status, source_signature_id, target_signature_id)
         VALUES ($1,$2,$3,$4,'right','left','standard',$5,$6,$7,$8,$9,$10)`,
        [randomUUID(), mapId, idOf.get(h.from), idOf.get(h.to), h.size, h.types[0], mass, time, near, far],
      );
    }

    // The rest of home's scan: a site of each kind, and holes nobody has jumped.
    await addSig('home', 'DVN-843', 'gas',      300,  'Barren Perimeter Reservoir');
    await addSig('home', 'IUE-172', 'relic',    600,  'Forgotten Perimeter Coronation Platform');
    await addSig('home', 'XOB-596', 'data',     5000, 'Unsecured Perimeter Amplifier');
    await addSig('home', 'KRB-703', 'wormhole', 240,  'Unidentified Wormhole', '', 'Drifter');
    await addSig('home', 'GCL-320', 'wormhole', 5,    'Unstable Wormhole');
    await addSig('home', 'MPS-457', 'unknown',  5);

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
