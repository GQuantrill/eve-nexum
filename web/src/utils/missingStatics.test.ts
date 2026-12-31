import { describe, it, expect } from 'vitest';
import { missingStaticsIndex } from './missingStatics';

const sys = (id: string, statics: string[]) => ({ id, statics });
const sig = (whType: string) => ({ id: whType, sigId: 'ABC-123', whType, leadsTo: '' });

describe('missingStaticsIndex', () => {
  it('lists statics with no sig or connection of that type', () => {
    expect(missingStaticsIndex([sys('a', ['D845', 'U210'])], [], {})).toEqual({ a: ['D845', 'U210'] });
  });
  it('a scanned sig of the type counts as found', () => {
    expect(missingStaticsIndex([sys('a', ['D845', 'U210'])], [], { a: [sig('D845')] })).toEqual({ a: ['U210'] });
  });
  it('a connection of the type from the system counts as found', () => {
    const links = [{ sourceId: 'a', targetId: 'b', type: 'U210' }];
    expect(missingStaticsIndex([sys('a', ['U210']), sys('b', [])], links, {})).toEqual({});
  });
  it('a connection drawn the other way counts, unless the far side has the same static', () => {
    const links = [{ sourceId: 'b', targetId: 'a', type: 'U210' }];
    expect(missingStaticsIndex([sys('a', ['U210']), sys('b', [])], links, {})).toEqual({});
    expect(missingStaticsIndex([sys('a', ['U210']), sys('b', ['U210'])], links, {})).toEqual({ a: ['U210'] });
  });
  it('a K162 says nothing about a static', () => {
    const links = [{ sourceId: 'a', targetId: 'b', type: 'K162' }];
    expect(missingStaticsIndex([sys('a', ['U210']), sys('b', [])], links, { a: [sig('K162')] })).toEqual({ a: ['U210'] });
  });
  it('systems without statics are left out', () => {
    expect(missingStaticsIndex([sys('hs', [])], [], {})).toEqual({});
  });
});
