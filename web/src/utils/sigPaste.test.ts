import { describe, it, expect } from 'vitest';
import { parseSigClipboard, pasteUpdatesFor, forScannedSystem, PASTED_WH_STATE } from './sigPaste';
import type { Signature } from '../types';

// Asked by a pilot: they scanned 48 sigs, marked the holes as wormholes by hand,
// disconnected, and now the scanner shows them as bare "Cosmic Signature"
// again. Will re-pasting with overwrite on reset them all? It must not.

const row = (...cols: string[]) => cols.join('\t');

const markedHole: Signature = {
  id: 'r1', sigId: 'ABC-123', sigType: 'wormhole', name: '', notes: 'bm down',
  whType: 'B274', whLeadsTo: 'HS', ghostType: '', massStatus: 'destabilized', timeStatus: 'eol',
  createdAt: '2026-10-28T20:00:00Z', updatedAt: '2026-10-28T20:00:00Z',
};

describe('re-pasting over sigs typed by hand', () => {
  it('reads an unscanned row as no type and no name', () => {
    const [p] = parseSigClipboard(row('ABC-123', 'Cosmic Signature', '', '', '0.0%', '4.2 AU'));
    expect(p).toMatchObject({ sigId: 'ABC-123', sigType: 'unknown', name: '', whLeadsTo: '' });
  });

  it('leaves a hand-marked wormhole exactly as it was', () => {
    const [p] = parseSigClipboard(row('ABC-123', 'Cosmic Signature', '', '', '0.0%', '4.2 AU'));
    expect(pasteUpdatesFor(markedHole, p)).toEqual({});
  });

  it('leaves its hole type, leads-to, mass and life alone when the scan agrees', () => {
    const [p] = parseSigClipboard(row('ABC-123', 'Cosmic Signature', 'Wormhole', 'Unstable Wormhole', '100.0%', '4.2 AU'));
    expect(pasteUpdatesFor(markedHole, p)).toEqual({ sigType: 'wormhole', name: 'Unstable Wormhole' });
  });

  it('still takes a type the scanner now knows', () => {
    const unknown: Signature = { ...markedHole, sigType: 'unknown', whType: '', whLeadsTo: '' };
    const [p] = parseSigClipboard(row('ABC-123', 'Cosmic Signature', 'Data Site', 'Unsecured Frontier Server', '100.0%', '4.2 AU'));
    expect(pasteUpdatesFor(unknown, p)).toEqual({ sigType: 'data', name: 'Unsecured Frontier Server' });
  });

  it('keeps cosmic anomalies out of the signature list', () => {
    expect(parseSigClipboard(row('XYZ-789', 'Cosmic Anomaly', 'Combat Site', 'Perimeter Ambush Point', '100.0%', '2 AU'))).toEqual([]);
  });
});

describe('pasting in a Drifter system', () => {
  const paste = [
    row('ABC-123', 'Cosmic Signature', 'Wormhole', 'Unidentified Wormhole', '100.0%', '2.1 AU'),
    row('DEF-456', 'Cosmic Signature', 'Wormhole', 'Unstable Wormhole', '100.0%', '3.4 AU'),
  ].join('\n');

  it('elsewhere, an unidentified hole leads into Drifter space, type unknown', () => {
    const [drifter] = forScannedSystem(parseSigClipboard(paste), 'C3');
    expect(drifter.whLeadsTo).toBe('Drifter');
    expect(drifter.whType).toBe('');
  });

  it('inside a Drifter hub, the unidentified holes lead out, so no leads-to is guessed', () => {
    const [drifter, normal] = forScannedSystem(parseSigClipboard(paste), 'Drifter');
    expect(drifter.whLeadsTo).toBe('');
    expect(drifter.name).toBe('Unidentified Wormhole'); // still marks it a Drifter hole
    expect(normal.whLeadsTo).toBe('');
  });

  it('inside a Drifter hub, the unidentified holes are K162s; the others stay untyped', () => {
    const [drifter, normal] = forScannedSystem(parseSigClipboard(paste), 'Drifter');
    expect(drifter.whType).toBe('K162');
    expect(normal.whType).toBe('');
  });

  it('fills the K162 into a blank type only, on a re-paste', () => {
    const [drifter] = forScannedSystem(parseSigClipboard(paste), 'Drifter');
    const blank: Signature = { ...markedHole, whType: '', whLeadsTo: '', name: 'Unidentified Wormhole' };
    expect(pasteUpdatesFor(blank, drifter)).toMatchObject({ whType: 'K162' });
    expect(pasteUpdatesFor({ ...blank, whType: 'B735' }, drifter)).not.toHaveProperty('whType');
  });
});

describe('scans from other client languages (#816)', () => {
  it('reads the site kinds a Chinese client shows', () => {
    const parsed = parseSigClipboard([
      row('YNP-540', '空间信号', '遗迹地点', '毁坏的萨沙纪念设施', '100.0%', '34.41 AU'),
      row('FCX-546', '空间信号', '数据地点', '萨沙中央信号发射中心', '100.0%', '48.63 AU'),
      row('WHO-111', '空间信号', '虫洞', '', '100.0%', '2.1 AU'),
    ].join('\n'));
    expect(parsed.map((p) => p.sigType)).toEqual(['relic', 'data', 'wormhole']);
    expect(parsed[0].name).toBe('毁坏的萨沙纪念设施');
  });

  it('reads German, French and Russian, and leaves their anomalies to the anomaly list', () => {
    const parsed = parseSigClipboard([
      row('AAA-001', 'Kosmische Signatur', 'Gasgebiet', '', '40.0%', '3 AU'),
      row('AAA-002', 'Signature cosmique', 'Site de données', '', '40.0%', '3 AU'),
      row('AAA-003', 'Скрытый сигнал', 'Червоточина', '', '40.0%', '3 AU'),
      row('AAA-004', 'Kosmische Anomalie', 'Kampfgebiet', 'Blood Hideaway', '100.0%', '3 AU'),
      row('AAA-005', 'Космическая аномалия', 'Боевой район', 'x', '100.0%', '3 AU'),
    ].join('\n'));
    expect(parsed.map((p) => [p.sigId, p.sigType])).toEqual([
      ['AAA-001', 'gas'], ['AAA-002', 'data'], ['AAA-003', 'wormhole'],
    ]);
  });

  it('reads the site kinds Spanish, Japanese and Korean clients show', () => {
    const parsed = parseSigClipboard([
      row('ENY-682', 'Señal cósmica', 'Zona de datos', 'Ctro. de mando central de los Ángeles', '100.0%', '26.52 AU'),
      row('HOF-372', 'Señal cósmica', 'Zona de combate', 'Grieta de flujo profundo', '100.0%', '19.72 AU'),
      row('WPQ-720', 'Señal cósmica', 'Zona de reliquias', 'x', '100.0%', '19.80 AU'),
      row('TFE-963', 'Señal cósmica', 'Agujero de gusano', 'Agujero de gusano inestable', '100.0%', '15.52 AU'),
      row('ZUE-192', 'Señal cósmica', 'Zona de gas', 'Nebulosa tenue', '100.0 %', '38.24 AU'),
      row('LEC-638', 'Señal cósmica', '', '', '0.0 %', '25.21 AU'),
      row('ALE-746', '宇宙のシグネチャ', 'データサイト', 'x', '100.0%', '86.31AU'),
      row('CBA-604', '宇宙のシグネチャ', '遺物サイト', 'x', '100.0%', '21.66AU'),
      row('ZUE-193', '宇宙のシグネチャ', 'ガスサイト', 'かすみのような星雲', '100.0%', '38.24AU'),
      row('FTM-876', '宇宙のシグネチャ', '', '', '0.0%', '23.59AU'),
      row('SBK-200', '宇宙のシグネチャ', '戦闘サイト', 'エンジェル要塞', '100.0%', '89.11AU'),
      row('TFE-964', '宇宙のシグネチャ', 'ワームホール', 'x', '100.0%', '15.52AU'),
      row('ALE-747', '코즈믹 시그니처', '데이터 사이트', 'x', '100.0%', '86.31 AU'),
      row('CBA-605', '코즈믹 시그니처', '유물 사이트', 'x', '100.0%', '21.66 AU'),
      row('ZUE-194', '코즈믹 시그니처', '가스 사이트', '소염 네뷸라', '100.0%', '38.24 AU'),
      row('FTM-877', '코즈믹 시그니처', '', '', '0.0%', '23.59 AU'),
      row('SBK-201', '코즈믹 시그니처', '전투 사이트', '엔젤 요새', '100.0%', '89.11 AU'),
      row('TFE-965', '코즈믹 시그니처', '웜홀', 'x', '100.0%', '15.52 AU'),
    ].join('\n'));
    expect(parsed.map((p) => p.sigType)).toEqual([
      'data', 'combat', 'relic', 'wormhole', 'gas', 'unknown', 'data', 'relic', 'gas', 'unknown', 'combat', 'wormhole',
      'data', 'relic', 'gas', 'unknown', 'combat', 'wormhole',
    ]);
    expect(parsed[10].name).toBe('エンジェル要塞');
    expect(parsed[8].name).toBe('かすみのような星雲');
    expect(parsed[14].name).toBe('소염 네뷸라');
  });

  it('takes a site kind it has no name for as ore, or gas when it says gas', () => {
    const parsed = parseSigClipboard([
      row('AAA-001', 'Señal cósmica', 'Zona de mena', 'x', '100.0 %', '3 AU'),
      row('AAA-002', '宇宙のシグネチャ', 'ガスサイト', 'x', '100.0%', '3AU'),
      row('AAA-003', '코즈믹 시그니처', '가스 사이트', 'x', '100.0%', '3 AU'),
      row('AAA-004', '宇宙のシグネチャ', '鉱石サイト', '', '40.0%', '3AU'),
      row('AAA-005', 'Señal cósmica', '', '', '0.0 %', '3 AU'),
      row('AAA-006', 'Señal cósmica', 'Zona de mena', '40.0 %', '3 AU', ''),
    ].join('\n'));
    expect(parsed.map((p) => p.sigType)).toEqual(['ore', 'gas', 'gas', 'ore', 'unknown', 'ore']);
    expect(parsed[5].name).toBe('');
    // A partial paste (no group column) isn't guessed at.
    expect(parseSigClipboard('AAA-007\t\tSomething\t')[0].sigType).toBe('unknown');
  });

  it('leaves Spanish, Japanese, Korean and Chinese anomalies to the anomaly list (#828)', () => {
    const parsed = parseSigClipboard([
      row('AAA-001', 'Cosmic Signature', 'Gas Site', '', '40.0%', '3 AU'),
      row('AAA-002', 'Anomalía cósmica', 'Combat Site', 'x', '100.0%', '3 AU'),
      row('AAA-003', '宇宙の特異点', 'Combat Site', 'x', '100.0%', '3 AU'),
      row('AAA-004', '코즈믹 어노말리', 'Combat Site', 'x', '100.0%', '3 AU'),
      row('AAA-005', '异常空间', '战斗地点', 'x', '100.0%', '3 AU'),
    ].join('\n'));
    expect(parsed.map((p) => p.sigId)).toEqual(['AAA-001']);
  });
});

describe('a hole first pasted as a wormhole', () => {
  const scanned = parseSigClipboard(row('ABC-123', 'Cosmic Signature', 'Wormhole', 'Unstable Wormhole', '100.0%', '4.2 AU'))[0];
  const bare: Signature = { ...markedHole, sigType: 'unknown', whType: '', whLeadsTo: '', massStatus: '', timeStatus: '' };

  it('starts at more than half its mass and less than a day', () => {
    expect(PASTED_WH_STATE).toEqual({ massStatus: 'moreThan50', timeStatus: 'lessThan24h' });
    expect(pasteUpdatesFor(bare, scanned)).toMatchObject(PASTED_WH_STATE);
  });

  it('keeps a mass or life someone noted before the scan named it', () => {
    const noted: Signature = { ...bare, timeStatus: 'lessThan4h' };
    const u = pasteUpdatesFor(noted, scanned);
    expect(u.massStatus).toBeUndefined();
    expect(u.timeStatus).toBeUndefined();
  });

  it('never resets a hole that was already a wormhole', () => {
    const cleared: Signature = { ...markedHole, massStatus: '', timeStatus: '' };
    expect(pasteUpdatesFor(cleared, scanned)).toEqual({ sigType: 'wormhole', name: 'Unstable Wormhole' });
  });
});
