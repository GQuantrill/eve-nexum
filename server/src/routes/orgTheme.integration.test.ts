import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const state = vi.hoisted(() => ({ over: {} as Record<string, unknown> }));
vi.mock('../config.js', async (importActual) => {
  const base = (await importActual<typeof import('../config.js')>()).config as Record<string, unknown>;
  return { config: new Proxy({}, { get: (_t, k: string) => (k in state.over ? state.over[k] : base[k]) }) };
});

import { ensureIntegrationDb, truncateAll, seedUser } from '../test/integrationDb.js';
import { adminRouter } from './admin.js';
import { authRouter } from './auth.js';
import { readOrgTheme, parseOrgTheme } from '../services/orgTheme.js';

const dbReady = await ensureIntegrationDb();
const CORP = 98000001, OTHER_CORP = 98000002;
const SEEDS = { primary: '#a03030', highlight: '#F0C040', bg: '#0a0808', accent: '#e0e0e0' };

function appFor(userId: number, corpId: number | null) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { session: Record<string, unknown> }).session = {
      userId, characterId: userId, userCorpId: corpId, userAllianceId: null,
    };
    next();
  });
  app.use('/api/admin', adminRouter);
  return app;
}

describe('parseOrgTheme', () => {
  it('keeps a name and four colours, and nothing else', () => {
    expect(parseOrgTheme({ name: '  Red  ', seeds: { ...SEEDS, extra: 'x' }, other: 1 }))
      .toEqual({ name: 'Red', seeds: { ...SEEDS, highlight: '#f0c040' } });
  });
  it('refuses anything that is not a #rrggbb colour', () => {
    expect(parseOrgTheme({ seeds: { ...SEEDS, bg: 'red' } })).toBeNull();
    expect(parseOrgTheme({ seeds: { ...SEEDS, bg: '#000;background:url(x)' } })).toBeNull();
    expect(parseOrgTheme({ seeds: { primary: '#000000' } })).toBeNull();
    expect(parseOrgTheme({ name: 5, seeds: SEEDS })).toBeNull();
    expect(parseOrgTheme(null)).toBeNull();
  });
  it('cuts a long name to 30 characters', () => {
    expect(parseOrgTheme({ name: 'x'.repeat(50), seeds: SEEDS })!.name).toHaveLength(30);
  });
});

describe.skipIf(!dbReady)('org colour theme (integration)', () => {
  let admin: number, member: number, otherAdmin: number;

  beforeEach(async () => {
    await truncateAll();
    state.over = { corpMode: true, allianceMode: false };
    admin      = await seedUser({ characterId: 1, corpId: CORP,       role: 'admin'    });
    member     = await seedUser({ characterId: 2, corpId: CORP,       role: 'readonly' });
    otherAdmin = await seedUser({ characterId: 3, corpId: OTHER_CORP, role: 'admin'    });
  });

  it('sets, reads back and clears the corp theme', async () => {
    const { body } = await request(appFor(admin, CORP)).put('/api/admin/org-theme')
      .send({ name: 'Corp red', seeds: SEEDS }).expect(200);
    expect(body.scope).toBe('corp');
    expect(body.theme).toMatchObject({ name: 'Corp red', seeds: { ...SEEDS, highlight: '#f0c040' } });
    expect((await request(appFor(admin, CORP)).get('/api/admin/org-theme').expect(200)).body.theme.name).toBe('Corp red');

    await request(appFor(admin, CORP)).delete('/api/admin/org-theme').expect(200);
    expect(await readOrgTheme({ kind: 'corp', id: CORP })).toBeNull();
  });

  it('refuses a theme that is not four colours', async () => {
    await request(appFor(admin, CORP)).put('/api/admin/org-theme')
      .send({ name: 'x', seeds: { ...SEEDS, bg: 'url(evil)' } }).expect(400);
    expect(await readOrgTheme({ kind: 'corp', id: CORP })).toBeNull();
  });

  it('does not let an ordinary member set it', async () => {
    await request(appFor(member, CORP)).put('/api/admin/org-theme').send({ seeds: SEEDS }).expect(403);
    await request(appFor(member, CORP)).delete('/api/admin/org-theme').expect(403);
  });

  it('keeps each corp to its own theme', async () => {
    await request(appFor(admin, CORP)).put('/api/admin/org-theme').send({ seeds: SEEDS }).expect(200);
    expect((await request(appFor(otherAdmin, OTHER_CORP)).get('/api/admin/org-theme').expect(200)).body.theme).toBeNull();
    await request(appFor(otherAdmin, OTHER_CORP)).delete('/api/admin/org-theme').expect(200);
    expect(await readOrgTheme({ kind: 'corp', id: CORP })).not.toBeNull();
  });

  it('gives the landing page the install theme, and nothing on an open install', async () => {
    const pub = express().use('/auth', authRouter);
    state.over = { corpMode: true, allianceMode: false, corpIds: [CORP], allianceIds: [] };
    expect((await request(pub).get('/auth/org').expect(200)).body.theme).toBeNull();

    await request(appFor(admin, CORP)).put('/api/admin/org-theme').send({ name: 'Red', seeds: SEEDS }).expect(200);
    const { body } = await request(pub).get('/auth/org').expect(200);
    expect(body.corpIds).toEqual([CORP]);
    expect(body.theme).toEqual({ scope: 'corp', name: 'Red', seeds: { ...SEEDS, highlight: '#f0c040' } });

    state.over = { corpMode: false, allianceMode: false, corpIds: [], allianceIds: [] };
    expect((await request(pub).get('/auth/org').expect(200)).body.theme).toBeNull();
  });
});
