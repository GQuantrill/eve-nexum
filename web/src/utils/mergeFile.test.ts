import { describe, it, expect } from 'vitest';
import { mergeFilePayload } from './mergeFile';

const f = (o: unknown, name = 'chain.json') => mergeFilePayload(JSON.stringify(o), name);

describe('mergeFilePayload', () => {
  it("knows nexum's export, new and old", () => {
    expect(f({ format: 'nexum-map', version: 2, name: 'Home', systems: [], connections: [] })?.format).toBe('nexum');
    expect(f({ name: 'Old', systems: [{ id: 'a', eveSystemId: 31000005, name: 'Thera' }], connections: [] })?.format).toBe('nexum');
  });

  it('reads both Wanderer exports, taking the map name when there is one', () => {
    const v1 = f({ version: 1, map: { name: 'Funni' }, systems: [{ solar_system_id: 31000005 }], connections: [] });
    expect(v1).toMatchObject({ format: 'wanderer', file: { name: 'Funni', version: 1 } });
    // Its systems are named too: still Wanderer, not an older nexum export.
    const named = f({
      version: 1, exported_at: '2026-12-08T22:21:37Z', map: { name: 'AFunnyMapChain', slug: 'funnimap' },
      systems: [{ name: 'J124744', solar_system_id: 31001363, position: { x: 0, y: 0 } }],
      connections: [{ source: 31002417, target: 31001363 }], signatures: [],
    });
    expect(named).toMatchObject({ format: 'wanderer', file: { name: 'AFunnyMapChain', version: 1 } });
    const old = f({ systems: [{ id: 31000005, position: { x: 0, y: 0 } }], connections: [] }, 'mymap.json');
    expect(old).toMatchObject({ format: 'wanderer', file: { name: 'mymap', signatures: [] } });
  });

  it('reads a Pathfinder export', () => {
    expect(f({ config: { name: 'PF' }, data: { systems: [], connections: [] } }))
      .toMatchObject({ format: 'pathfinder', file: { name: 'PF' } });
  });

  it('reads Tripwire chain data', () => {
    expect(f({ signatures: {}, wormholes: [] })).toMatchObject({ format: 'tripwire', file: { notes: {}, origin: null } });
  });

  it('turns away anything else', () => {
    expect(mergeFilePayload('not json', 'x.json')).toBeNull();
    expect(f([1, 2])).toBeNull();
    expect(f({ hello: 'world' })).toBeNull();
  });
});
