import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';

// The test DB has no SDE dogma, so stand in for the type -> size lookup.
vi.mock('./wormholes.js', async (orig) => ({
  ...(await orig<typeof import('./wormholes.js')>()),
  whSizeForCode: async (code: string | null | undefined) =>
    ({ M555: 'xl', B274: 'large', D382: 'medium' } as Record<string, string>)[(code ?? '').toUpperCase()] ?? null,
}));

import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { holeSizes } from './maps.js';

const dbReady = await ensureIntegrationDb();

describe.skipIf(!dbReady)('Discord hole sizes (integration)', () => {
  let mapId: string;
  let n = 0;

  const system = async (cls = 'C3'): Promise<string> => {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO map_systems (id, map_id, eve_system_id, name, system_class) VALUES ($1, $2, $3, $4, $5)`,
      [id, mapId, 31000300 + ++n, `J${n}`, cls]);
    return id;
  };
  const link = async (a: string, b: string, whType: string | null = null, size = 'large'): Promise<string> => {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO map_connections (id, map_id, source_id, target_id, wh_type, size) VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, mapId, a, b, whType, size]);
    return id;
  };
  const sig = (systemId: string, whType: string) => db.query(
    `INSERT INTO map_signatures (system_id, sig_id, sig_type, wh_type, wh_leads_to) VALUES ($1, $2, 'wormhole', $3, '')`,
    [systemId, `ABC-${++n}`, whType]);

  beforeEach(async () => {
    await truncateAll();
    const me = await seedUser({ characterId: 901, role: 'full' });
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO maps (user_id, name) VALUES ($1, 'M') RETURNING id`, [me]);
    mapId = rows[0].id;
  });

  it('an XL hole typed only on its signature counts as XL, not the saved Large', async () => {
    const a = await system(), b = await system();
    const c = await link(a, b);            // saved size: the default Large, no type
    await sig(a, 'M555');
    expect(await holeSizes([c])).toEqual(['xl']);
  });

  it("uses the connection's own type when it has one", async () => {
    const a = await system(), b = await system();
    expect(await holeSizes([await link(a, b, 'M555')])).toEqual(['xl']);
  });

  it('keeps the saved size when no type is known (K162 or none)', async () => {
    const a = await system(), b = await system();
    expect(await holeSizes([await link(a, b, 'K162', 'medium')])).toEqual(['medium']);
  });

  it('holds a hole touching a C1 to Medium', async () => {
    const a = await system('C1'), b = await system();
    expect(await holeSizes([await link(a, b, 'B274')])).toEqual(['medium']);
  });

  it('ignores gate links', async () => {
    const a = await system('HS'), b = await system('HS');
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO map_connections (id, map_id, source_id, target_id, connection_type) VALUES ($1, $2, $3, $4, 'gate')`,
      [id, mapId, a, b]);
    expect(await holeSizes([id])).toEqual([]);
  });
});
