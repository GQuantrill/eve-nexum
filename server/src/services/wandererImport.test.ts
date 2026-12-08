import { describe, it, expect } from 'vitest';
import { wandererSystemId, wandererLife, wandererSig } from './wandererImport';

describe('Wanderer import', () => {
  it('reads the system id from either export shape', () => {
    expect(wandererSystemId({ id: 31001363 })).toBe(31001363);
    expect(wandererSystemId({ solar_system_id: 31001363 })).toBe(31001363);
    expect(wandererSystemId({ solar_system_id: 'nope' })).toBeNaN();
  });

  it('reads life as end-of-life in the original export', () => {
    expect(wandererLife({ time_status: 1 }, false)).toEqual({ timeStatus: 'eol', lifetimeExpiresAt: null });
    expect(wandererLife({ time_status: 0 }, false).timeStatus).toBe('fresh');
  });

  it('reads life as hours left in version 1', () => {
    const now = Date.UTC(2026, 11, 8);
    const h16 = wandererLife({ time_status: 4 }, true, now);
    expect(h16.timeStatus).toBe('lessThan24h');
    expect(Date.parse(h16.lifetimeExpiresAt!)).toBe(now + 16 * 3_600_000 - 60_000);
    expect(wandererLife({ time_status: 1 }, true, now).timeStatus).toBe('lessThan1h');
    expect(wandererLife({ time_status: 2 }, true, now).timeStatus).toBe('lessThan4h');
    expect(wandererLife({ time_status: 6 }, true, now).timeStatus).toBe('fresh');
    expect(wandererLife({ time_status: 0 }, true, now)).toEqual({ timeStatus: 'fresh', lifetimeExpiresAt: null });
  });

  it('takes cosmic signatures only, with the hole code on wormholes', () => {
    expect(wandererSig({ eve_id: 'abc-123', kind: 'Cosmic Signature', group: 'Wormhole', type: 'k162', name: 'Unstable Wormhole' }))
      .toEqual({ sigId: 'ABC-123', sigType: 'wormhole', name: '', whType: 'K162', notes: '' });
    expect(wandererSig({ eve_id: 'DEF-456', kind: 'Cosmic Signature', group: 'Data Site', name: 'Unsecured Frontier Server' }))
      .toMatchObject({ sigType: 'data', name: 'Unsecured Frontier Server', whType: '' });
    expect(wandererSig({ eve_id: 'GHI-789', kind: 'Cosmic Anomaly', group: 'Combat Site' })).toBeNull();
    expect(wandererSig({ eve_id: '???', kind: 'Cosmic Signature' })).toBeNull();
  });
});
