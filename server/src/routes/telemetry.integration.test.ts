import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { ensureIntegrationDb, truncateAll } from '../test/integrationDb.js';
import { telemetryRouter } from './telemetry.js';

const dbReady = await ensureIntegrationDb();
const app = express();
app.use(express.json());
app.use('/api/telemetry', telemetryRouter);

describe.skipIf(!dbReady)('telemetry intake (integration)', () => {
  beforeEach(async () => { await truncateAll(); });

  it('caps new installs per address a day, but known ones keep reporting', async () => {
    // The endpoint is open; one address could otherwise mint endless fake installs.
    const ids = Array.from({ length: 6 }, () => randomUUID());
    for (const id of ids.slice(0, 5)) {
      await request(app).post('/api/telemetry').send({ instanceId: id, version: '6.7.3' }).expect(204);
    }
    await request(app).post('/api/telemetry').send({ instanceId: ids[5], version: '6.7.3' }).expect(429);
    await request(app).post('/api/telemetry').send({ instanceId: ids[0], version: '6.7.4' }).expect(204);
  });
});
