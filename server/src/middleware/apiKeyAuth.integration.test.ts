import { describe, it, expect, beforeEach, vi } from 'vitest';

// A corp-restricted deployment, whatever the environment running the tests is.
vi.mock('../config.js', async (importActual) => {
  const base = (await importActual<typeof import('../config.js')>()).config as Record<string, unknown>;
  return { config: new Proxy({}, { get: (_t, k: string) => (k === 'restrictedMode' ? true : base[k]) }) };
});
import express from 'express';
import request from 'supertest';
import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { db } from '../db.js';
import { config } from '../config.js';
import { hashApiKey } from '../utils/apiKeys.js';
import { apiKeyAuth } from './apiKeyAuth.js';
import { apiKeyLimiter } from './rateLimits.js';

const dbReady = await ensureIntegrationDb();

const app = express();
// Limited as in production (index.ts mounts apiKeyLimiter ahead of the API).
app.get('/t', apiKeyLimiter, apiKeyAuth, (req, res) => res.json({ ok: !!req.apiAuth }));

let nextChar = 9_100_000;
async function seedKey(corpId = 98000001) {
  const characterId = ++nextChar;
  const userId = await seedUser({ characterId, name: `K${characterId}`, role: 'full' });
  await db.query(`UPDATE users SET corp_id = $1 WHERE id = $2`, [corpId, userId]);
  const owner = (await db.query<{ id: number }>(`INSERT INTO owners DEFAULT VALUES RETURNING id`)).rows[0].id;
  await db.query(`UPDATE users SET owner_id = $1 WHERE id = $2`, [owner, userId]);
  const raw = `nxk_test_${characterId}`;
  await db.query(
    `INSERT INTO api_tokens (owner_id, context_user_id, token_hash, token_prefix, name, scope)
     VALUES ($1, $2, $3, 'nxk_', 'test', 'read')`, [owner, userId, hashApiKey(raw)]);
  return { userId, characterId, raw };
}

describe.skipIf(!dbReady)('API keys follow the account (integration)', () => {
  beforeEach(async () => {
    await truncateAll();
    // The test deployment is restricted: corp 98000001 is admitted.
    await db.query(`INSERT INTO access_grants (kind, eve_id) VALUES ('corp', 98000001)`);
  });

  it('works for an active user', async () => {
    const k = await seedKey();
    await request(app).get('/t').set('Authorization', `Bearer ${k.raw}`).expect(200);
  });

  it('stops working once the user is blocked', async () => {
    // Blocking ended their sessions but left the key reading corp maps.
    const k = await seedKey();
    await db.query(`UPDATE users SET blocked = TRUE WHERE id = $1`, [k.userId]);
    const r = await request(app).get('/t').set('Authorization', `Bearer ${k.raw}`).expect(401);
    expect(r.body.error).toMatch(/access removed/);
  });

  it('stops working when the deployment no longer admits them', async () => {
    // Revalidation ends the sessions of a pilot who left the admitted corp.
    expect(config.restrictedMode).toBe(true);
    const k = await seedKey(98000002); // a corp with no access grant
    await request(app).get('/t').set('Authorization', `Bearer ${k.raw}`).expect(401);
  });

  it('stops working once its character is moved to another account', async () => {
    const k = await seedKey();
    const other = (await db.query<{ id: number }>(`INSERT INTO owners DEFAULT VALUES RETURNING id`)).rows[0].id;
    await db.query(`UPDATE users SET owner_id = $1 WHERE id = $2`, [other, k.userId]);
    const res = await request(app).get('/t').set('Authorization', `Bearer ${k.raw}`);
    expect(res.status).toBe(401);
  });
});
