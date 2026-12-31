import { describe, it, expect } from 'vitest';
import { linkPasses, reachableFrom } from './chainReach';

const hole = (size: string, type: string | null = null, broken = false) =>
  ({ connectionType: 'standard', size, type, broken }) as never;
const caps = (code: string) => ({ H296: 2_000_000_000, N062: 1_000_000_000 } as Record<string, number>)[code];

describe('linkPasses', () => {
  it('lets anything through when no ship is picked', () => {
    expect(linkPasses(hole('small', null, true), 'any')).toBe(true);
  });
  it('goes by hole size', () => {
    expect(linkPasses(hole('small'), 'small')).toBe(true);
    expect(linkPasses(hole('small'), 'medium')).toBe(false);
    expect(linkPasses(hole('medium'), 'medium')).toBe(true);
    expect(linkPasses(hole('medium'), 'large')).toBe(false);
    expect(linkPasses(hole('large'), 'large')).toBe(true);
    expect(linkPasses(hole('large'), 'freighter')).toBe(false);
    expect(linkPasses(hole('xl'), 'freighter')).toBe(true);
  });
  it('wants a capital-sized hole for a capital, when the type is known', () => {
    expect(linkPasses(hole('xl', 'H296'), 'capital', caps)).toBe(true);
    expect(linkPasses(hole('xl', 'N062'), 'capital', caps)).toBe(false);
    expect(linkPasses(hole('xl', 'K162'), 'capital', caps)).toBe(true);
    expect(linkPasses(hole('xl', 'N062'), 'freighter', caps)).toBe(true);
  });
  it('a collapsed hole passes nothing', () => {
    expect(linkPasses(hole('xl', null, true), 'small')).toBe(false);
  });
  it('gates and bridges take all but capitals; cynos only capitals and jump freighters', () => {
    const gate = { connectionType: 'gate', size: 'large', type: null, broken: false } as never;
    const bridge = { connectionType: 'jumpgate', size: 'large', type: null, broken: false } as never;
    const cyno = { connectionType: 'cyno', size: 'large', type: null, broken: false } as never;
    expect(linkPasses(gate, 'freighter')).toBe(true);
    expect(linkPasses(gate, 'capital')).toBe(false);
    expect(linkPasses(bridge, 'capital')).toBe(false);
    expect(linkPasses(cyno, 'large')).toBe(false);
    expect(linkPasses(cyno, 'capital')).toBe(true);
    expect(linkPasses(cyno, 'freighter')).toBe(true);
  });
});

describe('reachableFrom', () => {
  const links = [
    { id: 'ab', sourceId: 'a', targetId: 'b' },
    { id: 'bc', sourceId: 'c', targetId: 'b' },
    { id: 'cd', sourceId: 'c', targetId: 'd' },
  ];
  it('follows links both ways', () => {
    expect([...reachableFrom('a', links, () => true)].sort()).toEqual(['a', 'b', 'c', 'd']);
  });
  it('stops at a link that does not pass', () => {
    expect([...reachableFrom('a', links, (id) => id !== 'bc')].sort()).toEqual(['a', 'b']);
  });
});
