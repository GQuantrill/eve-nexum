import { describe, it, expect } from 'vitest';
import { classifyAnom, parseAnomClipboard } from './anomParse';

// A probe-scanner row: id, group, type, name, signal, distance.
const row = (id: string, type: string, name: string) =>
  `${id}\tCosmic Anomaly\t${type}\t${name}\t100.0%\t1.02 AU`;

describe('anomaly classification', () => {
  it.each([
    ['combat site', 'Perimeter Ambush Point', 'combat'],
    ['ore site',    'Small Asteroid Cluster', 'ore'],
    ['homefront operations', 'Whatever',      'homefront'],
  ])('maps the scanner type "%s" to %s', (type, name, expected) => {
    expect(classifyAnom(type, name)).toBe(expected);
  });

  // The reported miss: these three arrive with a type column that doesn't
  // resolve, so they landed as Unknown. Matched on the site name instead.
  it.each([
    // 3-player operations
    'Salvage Research', 'Stabilize Rift', 'Traffic Stop',
    // 5-player operations
    'Abyssal Artifact Recovery', 'Dread Assault', 'Emergency Aid',
    'Metaliminal Meteoroid', 'Raid', 'Suspicious Signal',
  ])('classifies the homefront site "%s" even when the type column does not resolve', (name) => {
    expect(classifyAnom('', name)).toBe('homefront');
  });

  // All nine, so a future edit that drops one is caught rather than quietly
  // sending that site back to Unknown.
  it('knows all nine homefront operations', () => {
    const all = [
      'Salvage Research', 'Stabilize Rift', 'Traffic Stop',
      'Abyssal Artifact Recovery', 'Dread Assault', 'Emergency Aid',
      'Metaliminal Meteoroid', 'Raid', 'Suspicious Signal',
    ];
    expect(all.filter((n) => classifyAnom('', n) === 'homefront')).toHaveLength(9);
  });

  it('matches those names whatever the casing or padding', () => {
    expect(classifyAnom('', '  TRAFFIC STOP ')).toBe('homefront');
    expect(classifyAnom('', 'stabilize rift')).toBe('homefront');
  });

  // Tolerant of wording we haven't seen, so the next one CCP ships isn't a
  // silent Unknown just because the label changed.
  it.each(['homefront site', 'Homefront Operations', 'deadspace homefront thing'])(
    'treats any type containing "homefront" as homefront (%s)', (type) => {
      expect(classifyAnom(type.toLowerCase(), 'Unrecognised')).toBe('homefront');
    });

  it('still says unknown for something genuinely unrecognised', () => {
    expect(classifyAnom('', 'Some Site Nobody Has Mapped')).toBe('unknown');
    expect(classifyAnom('mystery type', '')).toBe('unknown');
  });
});

describe('parseAnomClipboard', () => {
  it('classifies the three homefront sites from a real paste', () => {
    const text = [
      row('AAA-111', '', 'Salvage Research'),
      row('BBB-222', '', 'Traffic Stop'),
      row('CCC-333', '', 'Stabilize Rift'),
      row('DDD-444', 'Combat Site', 'Perimeter Ambush Point'),
    ].join('\n');
    expect(parseAnomClipboard(text).map((a): [string, string] => [a.anomId, a.anomType])).toEqual([
      ['AAA-111', 'homefront'],
      ['BBB-222', 'homefront'],
      ['CCC-333', 'homefront'],
      ['DDD-444', 'combat'],
    ]);
  });

  // The pane split: signatures in the same paste belong to the other pane.
  it('ignores rows the scanner classes as signatures', () => {
    const text = [
      row('AAA-111', '', 'Traffic Stop'),
      'EEE-555\tCosmic Signature\tRelic Site\tRuined Sansha Monument\t100.0%\t2.0 AU',
    ].join('\n');
    const out = parseAnomClipboard(text);
    expect(out).toHaveLength(1);
    expect(out[0].anomId).toBe('AAA-111');
  });
});

describe('anomalies from other client languages (#816)', () => {
  it('takes German, French and Russian anomalies, with their kind', () => {
    const parsed = parseAnomClipboard([
      'AAA-001\tKosmische Anomalie\tKampfgebiet\tBlood Hideaway\t100.0%\t1 AU',
      'AAA-002\tAnomalie cosmique\tSite de minerai\tx\t100.0%\t1 AU',
      'AAA-003\tКосмическая аномалия\tБоевой район\tx\t100.0%\t1 AU',
      'AAA-004\tKosmische Signatur\tGasgebiet\t\t40.0%\t1 AU',
    ].join('\n'));
    expect(parsed.map((p) => [p.anomId, p.anomType])).toEqual([
      ['AAA-001', 'combat'], ['AAA-002', 'ore'], ['AAA-003', 'combat'],
    ]);
  });

  it('takes Spanish, Japanese, Korean and Chinese anomalies (#828)', () => {
    const parsed = parseAnomClipboard([
      'AAA-005\tAnomalía cósmica\tCombat Site\tx\t100.0%\t1 AU',
      'AAA-006\t宇宙の特異点\tCombat Site\tx\t100.0%\t1 AU',
      'AAA-007\t코즈믹 어노말리\tCombat Site\tx\t100.0%\t1 AU',
      'AAA-008\t异常空间\t战斗地点\tx\t100.0%\t1 AU',
    ].join('\n'));
    expect(parsed.map((p) => p.anomId)).toEqual(['AAA-005', 'AAA-006', 'AAA-007', 'AAA-008']);
    expect(parsed[3].anomType).toBe('combat');
  });
});
