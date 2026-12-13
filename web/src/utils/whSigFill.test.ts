import { describe, it, expect } from 'vitest';
import { linkFill, endType, type FillLink, type FillSig, type FillSystem } from './whSigFill';

const home: FillSystem = { id: 'h', name: 'J100001', systemClass: 'C3' };
const c5: FillSystem = { id: 'f', name: 'J200002', systemClass: 'C5' };
const c3b: FillSystem = { id: 'g', name: 'J300003', systemClass: 'C3' };
const systems = new Map([home, c5, c3b].map((s) => [s.id, s]));
// H296 leads to C5.
const whTypes = { H296: { dest: 'C5' } };
const link = (over: Partial<FillLink> = {}): FillLink =>
  ({ sourceId: 'h', targetId: 'f', connectionType: 'standard', type: 'H296', ...over });
const sig = (id: string, whType = '', leadsTo = ''): FillSig => ({ id, whType, leadsTo });

describe('linkFill', () => {
  it('fills a backing sig\'s blank leads-to and type from its link', () => {
    const s = sig('s1');
    expect(linkFill(s, home, systems, [link({ sourceSignatureId: 's1' })], { h: [s] }, whTypes))
      .toEqual({ whLeadsTo: 'J200002', whType: 'H296' });
  });

  it('gives the other end of the hole K162', () => {
    const s = sig('s2');
    expect(linkFill(s, c5, systems, [link({ targetSignatureId: 's2' })], { f: [s] }, whTypes))
      .toEqual({ whLeadsTo: 'J100001', whType: 'K162' });
  });

  it('takes the end from the far signature when it says', () => {
    const s = sig('s1', '', 'J200002');
    const far = sig('t1', 'K162', 'J100001');
    // Both C3: where the code leads can't tell, the far K162 can.
    const l = link({ targetId: 'g', type: 'H296' });
    const near = sig('s1', '', 'J300003');
    expect(linkFill(near, home, systems, [l], { h: [near], g: [{ ...far, leadsTo: 'J100001' }] }, whTypes))
      .toEqual({ whType: 'H296' });
    expect(linkFill(s, home, systems, [link()], { h: [s], f: [sig('t2', 'H296', 'J100001')] }, whTypes))
      .toEqual({ whType: 'K162' });
  });

  it('leaves alone what it can\'t be sure of', () => {
    // Filled already.
    expect(linkFill(sig('s1', 'H296', 'J200002'), home, systems, [link({ sourceSignatureId: 's1' })], {}, whTypes)).toEqual({});
    // Not tied: pinned to nothing, and not the backing sig.
    expect(linkFill(sig('s1'), home, systems, [link()], { h: [sig('s1')] }, whTypes)).toEqual({});
    // Two sigs pinned to the same system: which one is the hole?
    const a = sig('a', '', 'J200002'), b = sig('b', '', 'J200002');
    expect(linkFill(a, home, systems, [link()], { h: [a, b] }, whTypes)).toEqual({});
    // A severed link, or a gate.
    expect(linkFill(sig('s1'), home, systems, [link({ sourceSignatureId: 's1', broken: true })], {}, whTypes)).toEqual({});
    expect(linkFill(sig('s1'), home, systems, [link({ sourceSignatureId: 's1', connectionType: 'gate' })], {}, whTypes)).toEqual({});
  });
});

describe('endType', () => {
  it('needs something to tell the ends apart', () => {
    const l = link({ targetId: 'g' });
    expect(endType(l, home, c3b, '', whTypes)).toBeNull();          // C3 to C3, H296 goes to C5
    expect(endType(link({ type: null }), home, c5, '', whTypes)).toBeNull();
    expect(endType(link({ type: 'K162' }), home, c5, '', whTypes)).toBeNull();
    expect(endType(link({ type: 'K162' }), home, c5, 'K162', whTypes)).toBeNull();
  });
});
