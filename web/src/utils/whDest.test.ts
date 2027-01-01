import { describe, it, expect } from 'vitest';
import { arrivalClass, isDrifterHole, leadsToFromSigName, isUnresolvedLeadsTo, leadsToClasses, leadsToForTypeChange, typeClashesWithLeadsTo } from './whDest';

describe('leadsToFromSigName', () => {
  // A Drifter hole is the only one the scanner calls "Unidentified"; every
  // other unscanned hole is "Unstable Wormhole".
  it('reads an unidentified wormhole as leading to Drifter', () => {
    expect(leadsToFromSigName('Unidentified Wormhole')).toBe('Drifter');
  });

  it.each([
    'unidentified wormhole',
    'UNIDENTIFIED WORMHOLE',
    'Unidentified  Wormhole',
  ])('is not fussy about "%s"', (name) => {
    expect(leadsToFromSigName(name)).toBe('Drifter');
  });

  it.each([
    'Unstable Wormhole',
    'Wormhole',
    'Lesser Sansha Covert Research Facility',
    'Unidentified Structure',
    '',
  ])('implies nothing for "%s"', (name) => {
    expect(leadsToFromSigName(name)).toBe('');
  });
});

// The leads-to picker offers bands (C1-C3, C4-C5), exact classes (C1..C6) and
// K-space. Every one of those tokens has to be understood here, because the
// two functions below are what decide whether a hole is still "undived".
//
// This is the contract that breaks quietly: a token the resolver does not know
// falls through to "a specific connected system name", so the hole would be
// treated as already solved and drop out of the undived list -- no error, just
// a wormhole nobody goes back to.
describe('leads-to tokens offered by the picker', () => {
  const BANDS  = ['C1-C3', 'C4-C5'];
  const EXACT  = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6'];
  const OTHER  = ['C13', 'Thera', 'Pochven', 'Drifter', 'HS', 'LS', 'NS'];

  it('treats every offered token as unresolved, not as a pinned system', () => {
    for (const v of [...BANDS, ...EXACT, ...OTHER]) {
      expect(isUnresolvedLeadsTo(v)).toBe(true);
    }
  });

  it('resolves an exact class to exactly that class', () => {
    expect(leadsToClasses('C2')).toEqual(['C2']);
    expect(leadsToClasses('C5')).toEqual(['C5']);
    // and is case-insensitive, like every other consumer
    expect(leadsToClasses('c2')).toEqual(['C2']);
  });

  it('still expands the bands, so old data keeps matching', () => {
    expect(leadsToClasses('C1-C3')).toEqual(['C1', 'C2', 'C3']);
    expect(leadsToClasses('C4-C5')).toEqual(['C4', 'C5']);
  });

  it('a pinned system name is resolved, and names no class', () => {
    expect(isUnresolvedLeadsTo('J145359')).toBe(false);
    expect(leadsToClasses('J145359')).toEqual([]);
  });
});

describe('leadsToForTypeChange', () => {
  const types = { D382: { dest: 'c2' }, H296: { dest: 'c5' }, B274: { dest: 'hs' } };

  it('fills an empty leads-to from the type', () => {
    expect(leadsToForTypeChange('', 'D382', '', types)).toBe('C2');
  });

  it('replaces the class the previous type filled in when the type is corrected', () => {
    expect(leadsToForTypeChange('D382', 'H296', 'C2', types)).toBe('C5');
    expect(leadsToForTypeChange('D382', 'B274', 'c2', types)).toBe('HS');
  });

  it('keeps a pinned system name', () => {
    expect(leadsToForTypeChange('D382', 'H296', 'J123456', types)).toBeUndefined();
  });

  it('keeps a class picked by hand that the previous type did not imply', () => {
    expect(leadsToForTypeChange('D382', 'H296', 'C4-C5', types)).toBeUndefined();
    expect(leadsToForTypeChange('', 'H296', 'C3', types)).toBeUndefined();
  });

  it('clears the filled-in class when switching to K162 or clearing the type', () => {
    expect(leadsToForTypeChange('D382', 'K162', 'C2', types)).toBe('');
    expect(leadsToForTypeChange('D382', '', 'C2', types)).toBe('');
  });

  it('leaves an unchanged leads-to alone', () => {
    expect(leadsToForTypeChange('', 'K162', '', types)).toBeUndefined();
    expect(leadsToForTypeChange('D382', 'D382', 'C2', types)).toBeUndefined();
  });
});

describe('isDrifterHole', () => {
  it('is a wormhole the scanner called unidentified, whatever it now leads to', () => {
    expect(isDrifterHole({ sigType: 'wormhole', name: 'Unidentified Wormhole' })).toBe(true);
    expect(isDrifterHole({ sigType: 'wormhole', name: 'Unstable Wormhole' })).toBe(false);
    expect(isDrifterHole({ sigType: 'wormhole', name: '' })).toBe(false);
    expect(isDrifterHole({ sigType: 'data', name: 'Unidentified Wormhole' })).toBe(false);
  });
});

describe('typeClashesWithLeadsTo', () => {
  const types = { C140: { dest: 'ls' }, H296: { dest: 'c5' }, K162: { dest: '' } };
  it('clears a type that cannot lead where the leads-to now says', () => {
    expect(typeClashesWithLeadsTo('C140', 'C5', null, types)).toBe(true);
    expect(typeClashesWithLeadsTo('C140', 'J123456', 'C5', types)).toBe(true);
    expect(typeClashesWithLeadsTo('H296', 'C4-C5', null, types)).toBe(false);
    expect(typeClashesWithLeadsTo('C140', 'LS', null, types)).toBe(false);
  });
  it('leaves K162, unknown types and unknown destinations alone', () => {
    expect(typeClashesWithLeadsTo('K162', 'C5', null, types)).toBe(false);
    expect(typeClashesWithLeadsTo('ZZZZ', 'C5', null, types)).toBe(false);
    expect(typeClashesWithLeadsTo('C140', 'J123456', null, types)).toBe(false);
    expect(typeClashesWithLeadsTo('', 'C5', null, types)).toBe(false);
  });
});

describe('arrivalClass', () => {
  it('matches a Pochven system as Pochven, whatever its security says', () => {
    expect(arrivalClass('NS', 'Pochven')).toBe('Pochven');
    expect(arrivalClass('NS', 'Delve')).toBe('NS');
    expect(arrivalClass('C3', null)).toBe('C3');
  });
});
