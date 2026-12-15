import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { ensureIntegrationDb, truncateAll } from '../test/integrationDb.js';
import { db } from '../db.js';
import { systemsRouter } from './systems.js';

const dbReady = await ensureIntegrationDb();
const app = express();
app.use('/api/systems', systemsRouter);

describe.skipIf(!dbReady)('star map spots in one go (integration)', () => {
  beforeEach(async () => {
    await truncateAll();
    for (const [id, cls, x] of [[30910001, 'HS', 10], [30910002, 'NS', 20], [31910003, 'C3', 30]] as const) {
      await db.query(
        `INSERT INTO solar_systems (id, name, class, pos2d_x, pos2d_y) VALUES ($1, $2, $3, $4, 7)
         ON CONFLICT (id) DO UPDATE SET class = EXCLUDED.class, pos2d_x = EXCLUDED.pos2d_x, pos2d_y = 7`,
        [id, `S${id}`, cls, x]);
    }
  });

  it('returns K-space systems only, keyed by id', async () => {
    const r = await request(app).get('/api/systems/stars?ids=30910001,30910002,31910003,99');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ 30910001: { x: 10, y: 7 }, 30910002: { x: 20, y: 7 } });
  });

  it('refuses no ids or too many', async () => {
    expect((await request(app).get('/api/systems/stars?ids=')).status).toBe(400);
    const many = Array.from({ length: 301 }, (_, i) => 30000001 + i).join(',');
    expect((await request(app).get(`/api/systems/stars?ids=${many}`)).status).toBe(400);
  });
});
