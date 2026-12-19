import { describe, it, expect, beforeEach } from 'vitest';
import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { seedDemoMap } from './demoMap.js';

const dbReady = await ensureIntegrationDb();

describe.skipIf(!dbReady)('starter map (integration)', () => {
  let me: number;
  beforeEach(async () => {
    await truncateAll();
    me = await seedUser({ characterId: 900, role: 'full' });
  });

  it('seeds the whole chain, every link tied to a signature at both ends', async () => {
    await seedDemoMap(me);
    const { rows: [m] } = await db.query<{ id: string; name: string; chain_numbering: boolean }>(
      `SELECT id, name, chain_numbering FROM maps WHERE user_id = $1`, [me]);
    expect(m).toMatchObject({ name: 'Demo Map', chain_numbering: true });
    const { rows: sys } = await db.query<{ chain_label: string | null; is_home: boolean }>(
      `SELECT chain_label, is_home FROM map_systems WHERE map_id = $1`, [m.id]);
    expect(sys).toHaveLength(10);
    expect(sys.filter((s) => s.is_home)).toHaveLength(1);
    // Each chain number hangs off the one it extends.
    const { rows: links } = await db.query<{ a: string | null; b: string; signed: boolean }>(
      `SELECT s.chain_label AS a, t.chain_label AS b,
              (ss.system_id = s.id AND ts.system_id = t.id) AS signed
         FROM map_connections c
         JOIN map_systems s ON s.id = c.source_id JOIN map_systems t ON t.id = c.target_id
         LEFT JOIN map_signatures ss ON ss.id = c.source_signature_id
         LEFT JOIN map_signatures ts ON ts.id = c.target_signature_id
        WHERE c.map_id = $1`, [m.id]);
    expect(links).toHaveLength(9);
    for (const l of links) {
      expect(l.b.slice(0, -1)).toBe(l.a ?? '');
      expect(l.signed).toBe(true);
    }
  });

  it('does nothing for a pilot who already has a map', async () => {
    await seedDemoMap(me);
    await seedDemoMap(me);
    const { rows } = await db.query(`SELECT 1 FROM maps WHERE user_id = $1`, [me]);
    expect(rows).toHaveLength(1);
  });
});
