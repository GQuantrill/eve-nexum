import { reasonPurpose } from './iskDonations.js';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../db.js', () => ({ db: { query: vi.fn() } }));
vi.mock('../config.js', async (importActual) => {
  const base = (await importActual<typeof import('../config.js')>()).config as Record<string, unknown>;
  const iskMaps = { ...(base.iskMaps as object), enabled: true, corpId: 98000100, readerCharId: 90000100 };
  return { config: new Proxy({}, { get: (_t, k: string) => (k === 'iskMaps' ? iskMaps : base[k]) }) };
});

import { adRun, cleanTagline, cleanWebsite, isCorpPayment, scheduleAds, DAY_MS, TAGLINE_MAX } from './corpAds.js';

const PRICE = 500_000_000;
const at = (iso: string) => new Date(iso);

describe('adRun', () => {
  it('buys nothing until a full price has been paid', () => {
    expect(adRun([], PRICE, 30)).toEqual({ until: null, balance: 0 });
    expect(adRun([{ amount: 300_000_000, at: at('2026-12-01T00:00:00Z') }], PRICE, 30))
      .toEqual({ until: null, balance: 300_000_000 });
  });

  it('runs 30 days from the payment', () => {
    const r = adRun([{ amount: PRICE, at: at('2026-12-01T00:00:00Z') }], PRICE, 30);
    expect(r.until?.toISOString()).toBe('2026-12-31T00:00:00.000Z');
    expect(r.balance).toBe(0);
  });

  it('adds part payments up', () => {
    const r = adRun([
      { amount: 300_000_000, at: at('2026-12-01T00:00:00Z') },
      { amount: 200_000_000, at: at('2026-12-05T00:00:00Z') },
    ], PRICE, 30);
    expect(r.until?.toISOString()).toBe('2027-01-04T00:00:00.000Z');
  });

  it('extends a running advert from its end, so paying early wastes nothing', () => {
    const r = adRun([
      { amount: PRICE, at: at('2026-12-01T00:00:00Z') },
      { amount: PRICE, at: at('2026-12-20T00:00:00Z') },
    ], PRICE, 30);
    expect(r.until?.toISOString()).toBe('2027-01-30T00:00:00.000Z');
  });

  it('starts afresh after a lapse', () => {
    const r = adRun([
      { amount: PRICE, at: at('2026-10-01T00:00:00Z') },
      { amount: PRICE, at: at('2026-12-01T00:00:00Z') },
    ], PRICE, 30);
    expect(r.until?.toISOString()).toBe('2026-12-31T00:00:00.000Z');
  });

  it('turns one big payment into several blocks, and keeps the change', () => {
    const r = adRun([{ amount: 1_200_000_000, at: at('2026-12-01T00:00:00Z') }], PRICE, 30);
    expect(r.until?.getTime()).toBe(at('2026-12-01T00:00:00Z').getTime() + 60 * DAY_MS);
    expect(r.balance).toBe(200_000_000);
  });

  it('does not care what order the payments come in', () => {
    const a = { amount: PRICE, at: at('2026-12-01T00:00:00Z') };
    const b = { amount: PRICE, at: at('2026-12-10T00:00:00Z') };
    expect(adRun([b, a], PRICE, 30)).toEqual(adRun([a, b], PRICE, 30));
  });
});

describe('cleanTagline', () => {
  it('trims, squashes spaces and strips control and direction characters', () => {
    expect(cleanTagline('  Join   us\n\tfor  PvP \u202e ')).toBe('Join us for PvP');
  });
  it('cuts to the maximum length', () => {
    expect(cleanTagline('x'.repeat(200))).toHaveLength(TAGLINE_MAX);
  });
  it('refuses anything but text', () => {
    expect(cleanTagline(42)).toBeNull();
    expect(cleanTagline(undefined)).toBeNull();
    expect(cleanTagline('')).toBe('');
  });
});

describe('scheduleAds', () => {
  const P = 500, D = 30;
  const T0 = Date.UTC(2027, 0, 1);
  const day = (n: number) => new Date(T0 + n * DAY_MS);
  const pays = (...xs: Array<[number, number, number]>) => {
    const m = new Map<number, Array<{ amount: number; at: Date }>>();
    for (const [corp, amount, d] of xs) m.set(corp, [...(m.get(corp) ?? []), { amount, at: day(d) }]);
    return m;
  };

  it('runs everyone at once while there are spots', () => {
    const plan = scheduleAds(pays([1, P, 0], [2, P, 1]), P, D, 2, day(5).getTime());
    expect(plan.get(1)).toMatchObject({ live: true, until: day(30) });
    expect(plan.get(2)).toMatchObject({ live: true, until: day(31) });
  });

  it('queues the corp past the limit, and its days start only when it gets a spot', () => {
    const plan = scheduleAds(pays([1, P, 0], [2, P, 1], [3, P, 2]), P, D, 2, day(5).getTime());
    expect(plan.get(3)).toMatchObject({ live: false, queued: true, startsAt: day(30), until: day(60) });
    const later = scheduleAds(pays([1, P, 0], [2, P, 1], [3, P, 2]), P, D, 2, day(40).getTime());
    expect(later.get(1)).toMatchObject({ live: false, queued: false, until: day(30) });
    expect(later.get(3)).toMatchObject({ live: true, until: day(60) });
  });

  it('serves the queue first come, first served, and never pushes a running corp out', () => {
    // 1 runs; 2 then 3 wait; 1 pays again while running and simply runs on.
    const plan = scheduleAds(pays([1, P, 0], [2, P, 1], [3, P, 2], [1, P, 10]), P, D, 1, day(5).getTime());
    expect(plan.get(1)).toMatchObject({ live: true, until: day(60) });
    expect(plan.get(2)).toMatchObject({ queued: true, startsAt: day(60), until: day(90) });
    expect(plan.get(3)).toMatchObject({ queued: true, startsAt: day(90), until: day(120) });
  });

  it('puts a corp that comes back after its run ended at the back of the queue', () => {
    const plan = scheduleAds(pays([1, P, 0], [2, P, 31], [1, P, 32]), P, D, 1, day(33).getTime());
    expect(plan.get(2)).toMatchObject({ live: true });
    expect(plan.get(1)).toMatchObject({ queued: true, startsAt: day(61) });
  });

  it('keeps ISK short of a block as a balance', () => {
    const plan = scheduleAds(pays([1, 300, 0]), P, D, 10, day(1).getTime());
    expect(plan.get(1)).toMatchObject({ live: false, queued: false, until: null, balance: 300 });
  });
});

describe('cleanWebsite', () => {
  it('takes a web address, adding https:// when there is none', () => {
    expect(cleanWebsite('example.com')).toBe('https://example.com/');
    expect(cleanWebsite(' https://www.example.org/join?x=1 ')).toBe('https://www.example.org/join?x=1');
    expect(cleanWebsite('http://example.net')).toBe('http://example.net/');
    expect(cleanWebsite('')).toBe('');
    expect(cleanWebsite(undefined)).toBe('');
  });
  it('refuses anything else', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', 'https://a:b@example.com',
      'localhost', 'http://127.0.0.1', 'https://[::1]/', 'exa mple.com', 'https://example.com.', 'x'.repeat(201) + '.com', 42]) {
      expect(cleanWebsite(bad), String(bad)).toBeNull();
    }
  });
});

describe('isCorpPayment', () => {
  const base = { id: 1, date: '2026-12-01T00:00:00Z', amount: PRICE };
  it('takes a transfer from another corp to ours', () => {
    expect(isCorpPayment({ ...base, ref_type: 'corporation_account_withdrawal',
      first_party_id: 98000200, second_party_id: 98000100 })).toBe(true);
  });
  it('leaves pilot donations to maps', () => {
    expect(isCorpPayment({ ...base, ref_type: 'player_donation',
      first_party_id: 90000200, second_party_id: 98000100 })).toBe(false);
  });
  it('ignores money we paid out, and our own corp', () => {
    expect(isCorpPayment({ ...base, ref_type: 'corporation_account_withdrawal',
      first_party_id: 98000100, second_party_id: 98000200 })).toBe(false);
    expect(isCorpPayment({ ...base, amount: -PRICE, ref_type: 'corporation_account_withdrawal',
      first_party_id: 98000200, second_party_id: 98000100 })).toBe(false);
  });
});

describe('reasonPurpose', () => {
  it('reads adFree or maps from the Reason, loosely', () => {
    for (const r of ['adFree', 'ADFREE', 'ad free', ' Ad-Free! ']) expect(reasonPurpose(r)).toBe('adfree');
    for (const r of ['maps', 'Maps.', 'map']) expect(reasonPurpose(r)).toBe('maps');
    for (const r of [undefined, '', 'thanks', 'adfree please', 'more maps']) expect(reasonPurpose(r)).toBeNull();
  });
});
