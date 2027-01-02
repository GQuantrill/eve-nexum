import { describe, it, expect, vi, beforeEach } from 'vitest';

const api = vi.fn();
vi.mock('../api/client', () => ({ api: (...a: unknown[]) => api(...a), apiUrl: (p: string) => p }));

import type { Signature } from '../types';
import { useMapStore } from '../store/mapStore';
import { scheduleSigRemoval, isSigRemovalPending } from '../store/sigRemovalQueue';
import {
  looksLikeOtherSystem, lastDowntime, previousValues, pasteChanged, pushSigPasteUndo, undoSigPaste, undoStep,
  adoptRemovalSideEffects,
  type SigPasteRecord,
} from './sigPasteUndo';

const sig = (id: string, sigId: string, extra: Partial<Signature> = {}): Signature =>
  ({ id, sigId, sigType: 'unknown', name: '', notes: '', whType: '', whLeadsTo: '', ...extra } as Signature);

const rec = (r: Partial<SigPasteRecord>): SigPasteRecord =>
  ({ mapId: 'm1', systemId: 's1', created: [], updated: [], removed: [], at: 0, ...r });

beforeEach(() => {
  api.mockReset();
  api.mockResolvedValue({});
  useMapStore.setState({ activeMapId: 'm1', undoStack: [], sigRev: {} });
});

describe('looksLikeOtherSystem', () => {
  const today = new Date().toISOString();
  const have = [sig('1', 'ABC-123', { updatedAt: today }), sig('2', 'DEF-456', { updatedAt: today }), sig('3', 'GHI-789', { updatedAt: today })];
  it('says nothing when the system\'s list is from before the last downtime', () => {
    // 2027-01-02 12:00 UTC: downtime was 11:00 today; the list is from 10:00.
    const now = Date.parse('2027-01-02T12:00:00Z');
    const old = have.map((h) => ({ ...h, updatedAt: '2027-01-02T10:00:00Z' }));
    expect(looksLikeOtherSystem(old, ['XYZ-111', 'XYZ-222', 'XYZ-333'], now)).toBe(false);
    const fresh = have.map((h) => ({ ...h, updatedAt: '2027-01-02T11:30:00Z' }));
    expect(looksLikeOtherSystem(fresh, ['XYZ-111', 'XYZ-222', 'XYZ-333'], now)).toBe(true);
  });
  it('finds the last downtime on either side of 11:00 UTC', () => {
    expect(lastDowntime(Date.parse('2027-01-02T10:59:00Z'))).toBe(Date.parse('2027-01-01T11:00:00Z'));
    expect(lastDowntime(Date.parse('2027-01-02T11:00:00Z'))).toBe(Date.parse('2027-01-02T11:00:00Z'));
  });
  it('flags a scan sharing no id with a system that has a few', () => {
    expect(looksLikeOtherSystem(have, ['XYZ-111', 'XYZ-222', 'XYZ-333'])).toBe(true);
  });
  it('lets through a scan sharing any id', () => {
    expect(looksLikeOtherSystem(have, ['abc-123', 'XYZ-222', 'XYZ-333'])).toBe(false);
  });
  it('says nothing about small systems or small pastes', () => {
    expect(looksLikeOtherSystem(have.slice(0, 2), ['XYZ-111', 'XYZ-222', 'XYZ-333'])).toBe(false);
    expect(looksLikeOtherSystem(have, ['XYZ-111', 'XYZ-222'])).toBe(false);
    expect(looksLikeOtherSystem([...have, sig('4', '')], ['XYZ-111'])).toBe(false);
  });
});

describe('previousValues', () => {
  it('keeps only the fields that change, blanks as empty strings', () => {
    const s = sig('1', 'ABC-123', { sigType: 'unknown', name: 'Old' });
    expect(previousValues(s, { sigType: 'wormhole', name: 'Old' })).toEqual({ sigType: 'unknown' });
    expect(previousValues({ ...s, whLeadsTo: undefined } as unknown as Signature, { whLeadsTo: 'C5' }))
      .toEqual({ whLeadsTo: '' });
    expect(pasteChanged(rec({}))).toBe(false);
  });
});

describe('undoSigPaste', () => {
  it('calls off waiting removals, brings back deleted rows, drops new ones, restores fields', async () => {
    const waiting = sig('w1', 'AAA-111');
    const deleted = sig('d1', 'BBB-222', { sigType: 'wormhole', whLeadsTo: 'C3' });
    const kept = sig('k1', 'CCC-333');
    scheduleSigRemoval('m1', 's1', waiting, 60);
    api.mockImplementation((_url: string, opts?: { method?: string }) =>
      Promise.resolve(!opts ? [kept] : {}));

    await undoSigPaste(rec({
      created: ['n1'], updated: [{ id: 'u1', prev: { name: '' } }], removed: [waiting, deleted, kept],
    }));

    expect(isSigRemovalPending('w1')).toBe(false);
    const calls = api.mock.calls.map(([url, o]) => `${o?.method ?? 'GET'} ${url}`);
    expect(calls).toContain('DELETE /api/maps/m1/systems/s1/signatures/n1');
    expect(calls).toContain('PATCH /api/maps/m1/systems/s1/signatures/u1');
    // Only the one really gone is re-created; the waiting one and the one kept
    // by hand are not.
    const posts = api.mock.calls.filter(([, o]) => o?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0][1].body)).toMatchObject({ sigId: 'BBB-222', sigType: 'wormhole', whLeadsTo: 'C3' });
    expect(useMapStore.getState().sigRev.s1).toBe(1);
  });

  it('does nothing on another map', async () => {
    useMapStore.setState({ activeMapId: 'm2' });
    await undoSigPaste(rec({ created: ['n1'] }));
    expect(api).not.toHaveBeenCalled();
  });
});

describe('undo stack', () => {
  it('a paste is one Ctrl+Z step, and its Undo button runs it once', async () => {
    const step = pushSigPasteUndo(rec({ created: ['n1'] }));
    expect(useMapStore.getState().undoStack).toEqual([step]);
    await useMapStore.getState().undo();
    expect(api).toHaveBeenCalledTimes(1);
    await undoStep(step);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('the Undo button reaches a paste under later steps', async () => {
    const step = pushSigPasteUndo(rec({ created: ['n1'] }));
    const later = pushSigPasteUndo(rec({ created: ['n2'] }));
    await undoStep(step);
    expect(useMapStore.getState().undoStack).toEqual([later]);
    expect(api.mock.calls[0][0]).toBe('/api/maps/m1/systems/s1/signatures/n1');
  });

  it('a link severed by a removal is undone with the paste, not as its own step', async () => {
    const gone = sig('g1', 'GGG-111', { whLeadsTo: 'C2' });
    const step = pushSigPasteUndo(rec({ removed: [gone] }));
    const applied: unknown[] = [];
    useMapStore.setState({ applyUndoCommand: async (c) => { applied.push(c); } });
    const sever = { type: 'update_connection' as const, connectionId: 'c1', prev: { broken: false } };
    adoptRemovalSideEffects('g1', () => useMapStore.getState().pushUndo(sever));
    expect(useMapStore.getState().undoStack).toEqual([step]);
    // Removals not from a paste leave their steps where they are.
    const other = { ...sever, connectionId: 'c2' };
    adoptRemovalSideEffects('nope', () => useMapStore.getState().pushUndo(other));
    expect(useMapStore.getState().undoStack).toEqual([step, other]);
    api.mockImplementation((_u: string, o?: { method?: string }) => Promise.resolve(o ? {} : []));
    await undoStep(step);
    expect(applied).toEqual([sever]);
  });
});
