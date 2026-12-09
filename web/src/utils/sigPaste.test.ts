import { describe, it, expect } from 'vitest';
import { parseSigClipboard, pasteUpdatesFor, forScannedSystem } from './sigPaste';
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

  it('elsewhere, an unidentified hole leads into Drifter space', () => {
    expect(forScannedSystem(parseSigClipboard(paste), 'C3')[0].whLeadsTo).toBe('Drifter');
  });

  it('inside a Drifter hub, the unidentified holes lead out, so no leads-to is guessed', () => {
    const [drifter, normal] = forScannedSystem(parseSigClipboard(paste), 'Drifter');
    expect(drifter.whLeadsTo).toBe('');
    expect(drifter.name).toBe('Unidentified Wormhole'); // still marks it a Drifter hole
    expect(normal.whLeadsTo).toBe('');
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
