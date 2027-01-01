import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock ONLY config (real db). Proxy over the real config with a live-mutable
// override so tests can flip restrictedMode / adminCharId / install type.
const state = vi.hoisted(() => ({ over: {} as Record<string, unknown> }));
vi.mock('../config.js', async (importActual) => {
  const base = (await importActual<typeof import('../config.js')>()).config as Record<string, unknown>;
  return { config: new Proxy({}, { get: (_t, k: string) => (k in state.over ? state.over[k] : base[k]) }) };
});

// Mock ESI so the affiliation refresh is deterministic. `esi.rows` is the
// /characters/affiliation/ payload; `esi.ok=false` simulates an ESI outage.
const esi = vi.hoisted(() => ({ ok: true, status: 200, rows: [] as Array<{ character_id: number; corporation_id: number; alliance_id?: number }> }));
vi.mock('../utils/esi.js', () => ({
  esiFetch: vi.fn(async () => ({ ok: esi.ok, status: esi.status, json: async () => esi.rows } as unknown as Response)),
}));

import { ensureIntegrationDb, truncateAll, seedUser, seedSession, liveSessionCount } from '../test/integrationDb.js';
import { db } from '../db.js';
import { setSetting } from './appSettings.js';
import { revalidateActiveSessions } from './accessRevalidate.js';

const dbReady = await ensureIntegrationDb();

const grantCorp = (corpId: number) =>
  db.query(`INSERT INTO access_grants (id, kind, eve_id, source, created_at) VALUES (gen_random_uuid(), 'corp', $1, 'admin', NOW())`, [corpId]);

describe.skipIf(!dbReady)('revalidateActiveSessions (integration — real SQL)', () => {
  beforeEach(async () => {
    await truncateAll();
    state.over = { corpMode: true, allianceMode: false, corpIds: [1000], allianceIds: [2000], restrictedMode: true, adminCharId: 777 };
    esi.ok = true; esi.status = 200; esi.rows = [];
  });

  it('keeps a still-permitted user, evicts one no longer permitted', async () => {
    await grantCorp(500);
    const ok  = await seedUser({ characterId: 1, corpId: 500 });   // permitted by grant
    const bad = await seedUser({ characterId: 2, corpId: 999 });   // no grant, no standing
    await seedSession(ok);
    await seedSession(bad);

    const res = await revalidateActiveSessions();

    expect(res.usersEvicted).toBe(1);
    expect(res.sessionsKilled).toBe(1);
    expect(await liveSessionCount(ok)).toBe(1);
    expect(await liveSessionCount(bad)).toBe(0);
  });

  it('kills every live session of an evicted user', async () => {
    const bad = await seedUser({ characterId: 2, corpId: 999 });
    await seedSession(bad);
    await seedSession(bad);
    const res = await revalidateActiveSessions();
    expect(res.usersEvicted).toBe(1);
    expect(res.sessionsKilled).toBe(2);
    expect(await liveSessionCount(bad)).toBe(0);
  });

  it('never evicts the bootstrap admin, even with no grant', async () => {
    const admin = await seedUser({ characterId: 777, corpId: 999, role: 'admin' });
    await seedSession(admin);
    const res = await revalidateActiveSessions();
    expect(res.sessionsKilled).toBe(0);
    expect(await liveSessionCount(admin)).toBe(1);
  });

  it('evicts a blocked user even when a grant would otherwise permit them', async () => {
    await grantCorp(500);
    const u = await seedUser({ characterId: 3, corpId: 500, blocked: true });
    await seedSession(u);
    const res = await revalidateActiveSessions();
    expect(res.sessionsKilled).toBe(1);
    expect(await liveSessionCount(u)).toBe(0);
  });

  it('is a no-op in solo (unrestricted) mode', async () => {
    state.over = { ...state.over, restrictedMode: false };
    const u = await seedUser({ characterId: 4, corpId: 999 });
    await seedSession(u);
    const res = await revalidateActiveSessions();
    expect(res).toEqual({ usersEvicted: 0, sessionsKilled: 0, grantsPruned: 0 });
    expect(await liveSessionCount(u)).toBe(1);
  });

  it('open install: clears the alliance of a pilot who left it, in the users row and the live session', async () => {
    state.over = { ...state.over, restrictedMode: false, corpMode: false };
    const u = await seedUser({ characterId: 41, corpId: 1100, allianceId: 6000 });
    await seedSession(u);
    await db.query(`UPDATE sessions SET sess = jsonb_set(sess::jsonb, '{userAllianceId}', '6000')::json WHERE sess->>'userId' = $1`, [String(u)]);
    esi.rows = [{ character_id: 41, corporation_id: 1100 }];

    const res = await revalidateActiveSessions({ refreshAffiliation: true });

    expect(res).toEqual({ usersEvicted: 0, sessionsKilled: 0, grantsPruned: 0 });
    const { rows } = await db.query<{ alliance_id: number | null }>(`SELECT alliance_id FROM users WHERE id = $1`, [u]);
    expect(rows[0].alliance_id).toBeNull();
    const { rows: ss } = await db.query<{ a: string | null }>(`SELECT sess->>'userAllianceId' AS a FROM sessions WHERE sess->>'userId' = $1`, [String(u)]);
    expect(ss[0].a).toBeNull();
    expect(await liveSessionCount(u)).toBe(1);
  });

  it('open install: brings a stale session into line even when the users row already matches', async () => {
    state.over = { ...state.over, restrictedMode: false, corpMode: false };
    const u = await seedUser({ characterId: 43, corpId: 1100, allianceId: null });
    await seedSession(u);
    await db.query(`UPDATE sessions SET sess = jsonb_set(sess::jsonb, '{userAllianceId}', '6000')::json WHERE sess->>'userId' = $1`, [String(u)]);
    esi.rows = [{ character_id: 43, corporation_id: 1100 }];
    await revalidateActiveSessions({ refreshAffiliation: true });
    const { rows: ss } = await db.query<{ a: string | null }>(`SELECT sess->>'userAllianceId' AS a FROM sessions WHERE sess->>'userId' = $1`, [String(u)]);
    expect(ss[0].a).toBeNull();
  });

  it('refreshes a character used only through an API key (no session)', async () => {
    const u = await seedUser({ characterId: 44, corpId: 1000, allianceId: 6000 });
    const { rows: [o] } = await db.query<{ owner_id: number }>(`SELECT owner_id FROM users WHERE id = $1`, [u]);
    let ownerId = o.owner_id;
    if (ownerId == null) {
      ownerId = (await db.query<{ id: number }>(`INSERT INTO owners DEFAULT VALUES RETURNING id`)).rows[0].id;
      await db.query(`UPDATE users SET owner_id = $1 WHERE id = $2`, [ownerId, u]);
    }
    await db.query(`INSERT INTO api_tokens (owner_id, context_user_id, token_hash, token_prefix, name)
                    VALUES ($1, $2, 'h44', 'nx_', 'bot')`, [ownerId, u]);
    esi.rows = [{ character_id: 44, corporation_id: 1000 }];
    for (const restrictedMode of [true, false]) {
      await db.query(`UPDATE users SET alliance_id = 6000 WHERE id = $1`, [u]);
      state.over = { ...state.over, restrictedMode };
      await revalidateActiveSessions({ refreshAffiliation: true });
      const { rows } = await db.query<{ alliance_id: number | null }>(`SELECT alliance_id FROM users WHERE id = $1`, [u]);
      expect(rows[0].alliance_id).toBeNull();
    }
  });

  it('open install: an ESI outage changes nothing', async () => {
    state.over = { ...state.over, restrictedMode: false, corpMode: false };
    const u = await seedUser({ characterId: 42, corpId: 1100, allianceId: 6000 });
    await seedSession(u);
    esi.ok = false; esi.status = 503;
    await revalidateActiveSessions({ refreshAffiliation: true });
    const { rows } = await db.query<{ alliance_id: number | null }>(`SELECT alliance_id FROM users WHERE id = $1`, [u]);
    expect(rows[0].alliance_id).toBe(6000);
  });

  it('ignores expired sessions (only live sessions are scanned)', async () => {
    const u = await seedUser({ characterId: 5, corpId: 999 }); // not permitted
    await seedSession(u, { expired: true });
    const res = await revalidateActiveSessions();
    expect(res.sessionsKilled).toBe(0);
    // The expired row is left untouched (the scan never reached this user).
    expect(await liveSessionCount(u)).toBe(1);
  });

  describe('affiliation refresh (refreshAffiliation: true)', () => {
    it('evicts a pilot who left an admitted corp (fresh corp, not stored)', async () => {
      await grantCorp(500);
      const u = await seedUser({ characterId: 1, corpId: 500 }); // stored corp is admitted...
      await seedSession(u);
      esi.rows = [{ character_id: 1, corporation_id: 999 }]; // ...but ESI says they left to 999

      const res = await revalidateActiveSessions({ refreshAffiliation: true });

      expect(res.sessionsKilled).toBe(1);
      expect(await liveSessionCount(u)).toBe(0);
      // The stale corp_id is updated + a corp_change is audited.
      const { rows } = await db.query<{ corp_id: number }>(`SELECT corp_id FROM users WHERE id = $1`, [u]);
      expect(rows[0].corp_id).toBe(999);
      const audit = await db.query(`SELECT 1 FROM admin_audit WHERE action='corp_change' AND target_user_id=$1`, [u]);
      expect(audit.rows).toHaveLength(1);
    });

    it('keeps a pilot who moved INTO an admitted corp (stored corp was not admitted)', async () => {
      await grantCorp(500);
      const u = await seedUser({ characterId: 2, corpId: 999 }); // stored corp not admitted...
      await seedSession(u);
      esi.rows = [{ character_id: 2, corporation_id: 500 }]; // ...but now in the admitted corp

      const res = await revalidateActiveSessions({ refreshAffiliation: true });

      expect(res.sessionsKilled).toBe(0);
      expect(await liveSessionCount(u)).toBe(1);
      const { rows } = await db.query<{ corp_id: number }>(`SELECT corp_id FROM users WHERE id = $1`, [u]);
      expect(rows[0].corp_id).toBe(500);
      // The live session's scope is refreshed in place (not evicted) to the new corp.
      const sess = await db.query<{ corp: string | null }>(
        `SELECT sess->>'userCorpId' AS corp FROM sessions WHERE (sess->>'userId')::int = $1`, [u]);
      expect(sess.rows[0].corp).toBe('500');
    });

    it('falls back to stored ids on an ESI outage (no mass eviction)', async () => {
      await grantCorp(500);
      const u = await seedUser({ characterId: 3, corpId: 500 }); // permitted by stored
      await seedSession(u);
      esi.ok = false; esi.status = 503; // ESI down

      const res = await revalidateActiveSessions({ refreshAffiliation: true });

      expect(res.sessionsKilled).toBe(0);
      expect(await liveSessionCount(u)).toBe(1);
    });

    it('updates a changed alliance_id even when the corp is unchanged', async () => {
      await grantCorp(500);
      const u = await seedUser({ characterId: 4, corpId: 500, allianceId: null });
      await seedSession(u);
      esi.rows = [{ character_id: 4, corporation_id: 500, alliance_id: 3000 }];

      await revalidateActiveSessions({ refreshAffiliation: true });

      const { rows } = await db.query<{ alliance_id: number }>(`SELECT alliance_id FROM users WHERE id = $1`, [u]);
      expect(rows[0].alliance_id).toBe(3000);
    });
  });

  it('keeps a user admitted purely by the standings auto-admit', async () => {
    await setSetting('standings_login_enabled', 'true', null);
    await setSetting('standings_login_threshold', '5', null);
    await db.query(`INSERT INTO corp_standings (corp_id, contact_kind, contact_id, standing, updated_at) VALUES (1000, 'corporation', 600, 10, NOW())`);
    const u = await seedUser({ characterId: 6, corpId: 600 }); // no grant, but +10 standing
    await seedSession(u);
    const res = await revalidateActiveSessions();
    expect(res.sessionsKilled).toBe(0);
    expect(await liveSessionCount(u)).toBe(1);
  });

  // Standing-derived login grants (source 'share' from a map-share's also-grant-
  // login) must not outlive the standing that justified them — the guest-corp
  // grandfathering leak.
  describe('pruning standing-derived grants', () => {
    // A synced-but-neutral contact row so the deployment counts as "contacts
    // synced" (fail-safe guard) without holding corp 500 at positive standing.
    const seedSyncedContacts = () =>
      db.query(`INSERT INTO corp_standings (corp_id, contact_kind, contact_id, standing, updated_at) VALUES (1000, 'corporation', 999, 5, NOW())`);
    const shareGrant = (kind: 'corp' | 'alliance' | 'character', eveId: number) =>
      db.query(`INSERT INTO access_grants (id, kind, eve_id, source, created_at) VALUES (gen_random_uuid(), $1, $2, 'share', NOW())`, [kind, eveId]);
    const grantExists = async (kind: string, eveId: number): Promise<boolean> =>
      (await db.query(`SELECT 1 FROM access_grants WHERE kind = $1 AND eve_id = $2`, [kind, eveId])).rows.length > 0;

    it('prunes a share grant whose standing is gone, then evicts the user it admitted', async () => {
      await seedSyncedContacts();                 // contacts synced, but 500 not held
      await shareGrant('corp', 500);              // guest corp admitted only by this
      const u = await seedUser({ characterId: 20, corpId: 500 });
      await seedSession(u);

      const res = await revalidateActiveSessions();

      expect(res.grantsPruned).toBe(1);
      expect(await grantExists('corp', 500)).toBe(false);
      expect(res.sessionsKilled).toBe(1);
      expect(await liveSessionCount(u)).toBe(0);
    });

    it('keeps a share grant while the standing still holds', async () => {
      await seedSyncedContacts();
      await db.query(`INSERT INTO corp_standings (corp_id, contact_kind, contact_id, standing, updated_at) VALUES (1000, 'corporation', 500, 8, NOW())`);
      await shareGrant('corp', 500);
      const u = await seedUser({ characterId: 21, corpId: 500 });
      await seedSession(u);

      const res = await revalidateActiveSessions();

      expect(res.grantsPruned).toBe(0);
      expect(await grantExists('corp', 500)).toBe(true);
      expect(await liveSessionCount(u)).toBe(1);
    });

    it('never prunes an admin grant, even with no standing', async () => {
      await seedSyncedContacts();                 // synced, 500 not held
      await grantCorp(500);                        // source='admin'
      const u = await seedUser({ characterId: 22, corpId: 500 });
      await seedSession(u);

      const res = await revalidateActiveSessions();

      expect(res.grantsPruned).toBe(0);
      expect(await grantExists('corp', 500)).toBe(true);
      expect(await liveSessionCount(u)).toBe(1);
    });

    it('fail-safe: prunes nothing when contacts have never been synced', async () => {
      // No corp_standings rows at all → the table isn't a trustworthy "who lost
      // standing" signal, so share grants are left intact.
      await shareGrant('corp', 500);
      const u = await seedUser({ characterId: 23, corpId: 500 });
      await seedSession(u);

      const res = await revalidateActiveSessions();

      expect(res.grantsPruned).toBe(0);
      expect(await grantExists('corp', 500)).toBe(true);
      expect(await liveSessionCount(u)).toBe(1);
    });

    it('never prunes a character share grant (deliberate 1:1, not standing-gated)', async () => {
      await seedSyncedContacts();
      await shareGrant('character', 424242);       // no standing for this char
      const res = await revalidateActiveSessions();
      expect(res.grantsPruned).toBe(0);
      expect(await grantExists('character', 424242)).toBe(true);
    });
  });
});
