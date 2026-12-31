import { describe, it, expect } from 'vitest';
import { parseObservations } from './storms.js';

// EVE-Scout's /v2/public/observations, as it answers (names made up).
const FEED = [
  {
    id: '6390', created_at: '2026-12-29T14:46:57.000Z', created_by_id: 1, created_by_name: 'Pilot One',
    observed_in_person: false, observation_type: 'electric_a', observation_category: 'storm',
    display_name: 'Electric Storm', hours_in_system: 44, system_id: 30000598, system_name: 'GPD5-0',
    region_id: 10000006, region_name: 'Wicked Creek',
  },
  {
    id: '6395', created_at: '2026-12-30T10:40:04.000Z', created_by_id: 2, created_by_name: 'Pilot Two',
    observed_in_person: true, observation_type: 'plasma_b', observation_category: 'storm',
    display_name: 'Plasma Storm', hours_in_system: null, system_id: 30003186, system_name: 'ND-X7X',
    region_id: 10000040, region_name: 'Oasa',
  },
];

describe('parseObservations', () => {
  it('reads each storm, with the system id and the time as the page showed it', () => {
    expect(parseObservations(FEED)).toEqual([
      {
        eveSystemId: 30000598, systemName: 'GPD5-0', regionName: 'Wicked Creek', stormName: 'Electric A',
        stormType: 'electric', lastReport: 'Dec-29@14:46', reportedAt: '2026-12-29T14:46:57.000Z',
        hoursInSystem: 44, reportedBy: 'Pilot One',
      },
      {
        eveSystemId: 30003186, systemName: 'ND-X7X', regionName: 'Oasa', stormName: 'Plasma B',
        stormType: 'plasma', lastReport: 'Dec-30@10:40', reportedAt: '2026-12-30T10:40:04.000Z',
        hoursInSystem: null, reportedBy: 'Pilot Two',
      },
    ]);
  });

  it('keeps only storms, and skips rows with no system', () => {
    const rows = parseObservations([
      { ...FEED[0], observation_category: 'wormhole' },
      { ...FEED[0], system_name: '' },
      { ...FEED[0], observation_type: 'mystery_a', display_name: 'Odd Storm', created_at: 'not a date' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stormType: 'unknown', stormName: 'Odd Storm', lastReport: '', reportedAt: null });
  });

  it('throws when the feed is not a list', () => {
    expect(() => parseObservations({ error: 'down' })).toThrow();
  });
});
