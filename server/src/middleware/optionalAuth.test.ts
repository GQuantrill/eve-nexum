import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../routes/share.js', () => ({
  lookupShareToken: vi.fn(async (t: string) => (t === 'good' ? { status: 'valid', mapId: 'm1' } : { status: 'invalid' })),
}));
import { optionalAuth } from './optionalAuth.js';

const app = express();
app.use((req, _res, next) => { (req as unknown as { session: object }).session = {}; next(); });
app.get('/x', optionalAuth, (_req, res) => res.json({ ok: true }));

describe('share token', () => {
  it('is read from the X-Share-Token header, keeping it out of URLs and logs', async () => {
    await request(app).get('/x').set('X-Share-Token', 'good').expect(200);
    await request(app).get('/x').set('X-Share-Token', 'bad').expect(401);
  });

  it('still works in the query string, for EventSource and older clients', async () => {
    await request(app).get('/x?shareToken=good').expect(200);
    await request(app).get('/x').expect(401);
  });
});
