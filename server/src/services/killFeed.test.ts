import { describe, it, expect, beforeEach, vi } from 'vitest';

// Spy on what a processed killmail is counted into, and keep the DB-touching
// side (map publishing, Discord) out of the way.
const pvp = vi.hoisted(() => ({ recorded: [] as Array<[number, number]> }));
vi.mock('./pvpHistory.js', () => ({
  recordPvpKill: (sys: number, at: number) => { pvp.recorded.push([sys, at]); },
  flushPvpKills: async () => {},
}));
vi.mock('./mapEvents.js', () => ({ activeMapIds: () => [], publishToMap: () => {} }));
const discord = vi.hoisted(() => ({ sent: [] as Array<{ url: string; kind: string; why?: string[] }> }));
vi.mock('./discord.js', () => ({
  notifyDiscord: (url: string, embed: { kind: string; why?: string[] }) => { discord.sent.push({ url, ...embed }); },
  killEmbed: () => ({ kind: 'kill' }),
  specialKillEmbed: (_k: unknown, why: string[]) => ({ kind: 'special', why }),
}));
vi.mock('./appSettings.js', () => ({ getSetting: async () => null, setSetting: async () => {} }));

import { planStart, processKill, dispatchDiscord, type KillRow, retryAfterMs, refusedWaitMs } from './killFeed.js';
import { recentKillsForSystems } from './killBuffer.js';
import { config } from '../config.js';

describe('planStart', () => {
  it('with no saved position, reads back over the backfill window as a replay', () => {
    expect(planStart(1_000_000, 997_000, null)).toEqual({ start: 997_000, replayUntil: 999_999 });
  });

  it('resumes just after the saved position when that is earlier than the window', () => {
    // Down for longer than the window: pick up every killmail since we stopped.
    expect(planStart(1_000_000, 997_000, 990_000)).toEqual({ start: 990_001, replayUntil: 990_000 });
  });

  it('still reads the whole window when the saved position is recent', () => {
    // A quick restart: replay the window to refill memory; only what came after
    // the saved position is new.
    expect(planStart(1_000_000, 997_000, 999_500)).toEqual({ start: 997_000, replayUntil: 999_500 });
  });

  it('never replays more than a day or so after a long outage', () => {
    const plan = planStart(1_000_000, 997_000, 10);
    expect(plan.start).toBe(1_000_000 - 30_000);
    expect(plan.replayUntil).toBe(10);
  });

  it('ignores a saved position at or past the head (R2Z2 was reset)', () => {
    expect(planStart(1_000, 900, 5_000)).toEqual({ start: 900, replayUntil: 999 });
  });
});

let nextId = 9_000_000_000;
function kill(over: { value?: number; npc?: boolean; system?: number; attackers?: number } = {}) {
  const id = nextId++;
  return {
    killmail_id: id,
    uploaded_at: Math.floor(Date.now() / 1000),
    zkb: { totalValue: over.value ?? 12_000, npc: over.npc ?? false, solo: false },
    esi: {
      killmail_id: id,
      killmail_time: new Date().toISOString(),
      solar_system_id: over.system ?? 30000142,
      victim: { ship_type_id: 670, character_id: 9001, corporation_id: 98001, alliance_id: 99001 },
      attackers: Array.from({ length: over.attackers ?? 2 }, (_, i) => ({
        character_id: 8000 + i, corporation_id: 98100, alliance_id: 99100, ship_type_id: 587, final_blow: i === 0,
      })),
    },
  };
}

describe('processKill', () => {
  beforeEach(() => { pvp.recorded = []; });

  it('buffers a kill below the ISK floor, for the killboard pane', async () => {
    const k = kill({ value: 12_000, system: 31000001 });
    await processKill(k);
    const got = recentKillsForSystems(new Set([31000001]), 10);
    expect(got.map((b) => b.killmailId)).toContain(k.killmail_id);
    const b = got.find((x) => x.killmailId === k.killmail_id)!;
    expect(b).toMatchObject({ victimAllianceId: 99001, finalBlowAllianceId: 99100, attackerCount: 2 });
    // ...but the kill log, which applies the floor, leaves it out.
    expect(recentKillsForSystems(new Set([31000001]), 10, config.killFeed.minValueIsk)
      .some((x) => x.killmailId === k.killmail_id)).toBe(false);
  });

  it('counts a player kill into the PvP history, but not an NPC one', async () => {
    await processKill(kill({ system: 31000002 }));
    await processKill(kill({ system: 31000002, npc: true }));
    expect(pvp.recorded.filter(([s]) => s === 31000002)).toHaveLength(1);
  });

  it('buffers a replayed killmail but does not count it again', async () => {
    const k = kill({ system: 31000003 });
    await processKill(k, true);
    expect(pvp.recorded).toHaveLength(0);
    expect(recentKillsForSystems(new Set([31000003]), 10).map((b) => b.killmailId)).toContain(k.killmail_id);
  });

  it('handles each killmail once', async () => {
    const k = kill({ system: 31000004 });
    await processKill(k);
    await processKill(k);
    expect(pvp.recorded.filter(([s]) => s === 31000004)).toHaveLength(1);
  });
});

describe('dispatchDiscord', () => {
  const kill = (totalValue: number, special: KillRow['special']) => ({
    killmailId: 1, atMs: 0, eveSystemId: 30000142, systemName: 'Jita', regionName: 'The Forge',
    shipTypeId: 587, shipTypeName: 'Rifter', totalValue, victimCharacterId: null, victimName: null,
    victimCorporationId: null, victimCorpName: null, npc: false, special, finalBlow: null,
  }) as KillRow;
  const hook = (h: Partial<{ killWebhook: string | null; killMinIsk: string; specialWebhook: string | null; specialKinds: string[] }>) => ({
    killWebhook: null, killMinIsk: '0', specialWebhook: null, specialKinds: ['capital', 'billion', 'dictor', 'smartbomb'], ...h,
  });
  beforeEach(() => { discord.sent = []; });

  it('sends a special kill to the special webhook, for the kinds the org chose', () => {
    dispatchDiscord([hook({ specialWebhook: 'S', specialKinds: ['dictor'] })], kill(5e6, ['dictor', 'smartbomb']), false);
    expect(discord.sent).toEqual([{ url: 'S', kind: 'special', why: ['dictor'] }]);
  });

  it('skips the special webhook when none of the kinds were chosen', () => {
    dispatchDiscord([hook({ specialWebhook: 'S', specialKinds: ['capital'] })], kill(5e6, ['dictor']), false);
    expect(discord.sent).toEqual([]);
  });

  it('only sends the ordinary alert for kills over the feed floor and the org minimum', () => {
    dispatchDiscord([hook({ killWebhook: 'K', killMinIsk: '100000000' })], kill(5e6, ['dictor']), false);
    dispatchDiscord([hook({ killWebhook: 'K', killMinIsk: '100000000' })], kill(5e7, []), true);
    expect(discord.sent).toEqual([]);
    dispatchDiscord([hook({ killWebhook: 'K', killMinIsk: '100000000' })], kill(2e8, []), true);
    expect(discord.sent).toEqual([{ url: 'K', kind: 'kill' }]);
  });

  it('posts once when both alerts share a webhook, as the special one', () => {
    dispatchDiscord([hook({ killWebhook: 'X', specialWebhook: 'X' })], kill(2e9, ['billion']), true);
    expect(discord.sent).toEqual([{ url: 'X', kind: 'special', why: ['billion'] }]);
  });
});

describe('when R2Z2 refuses us', () => {
  it('reads Retry-After as seconds or a date, ignoring rubbish', () => {
    expect(retryAfterMs('120')).toBe(120_000);
    expect(retryAfterMs(new Date(10_000 + 90_000).toUTCString(), 10_000)).toBe(90_000);
    expect(retryAfterMs(null)).toBeNull();
    expect(retryAfterMs('soon')).toBeNull();
    expect(retryAfterMs('0')).toBeNull();
    expect(retryAfterMs('999999')).toBe(2 * 60 * 60_000); // capped
  });

  it('waits minutes, doubling to half an hour, or longer if asked', () => {
    expect([1, 2, 3, 4, 5, 6].map((n) => refusedWaitMs(n, null) / 60_000)).toEqual([2, 4, 8, 16, 30, 30]);
    expect(refusedWaitMs(1, 60 * 60_000)).toBe(60 * 60_000);
    expect(refusedWaitMs(3, 30_000)).toBe(8 * 60_000);
  });
});
