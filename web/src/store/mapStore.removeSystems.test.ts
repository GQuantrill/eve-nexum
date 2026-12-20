import { describe, it, expect, vi, beforeEach } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('../api/client', () => ({ api, apiUrl: (p: string) => p }));

import { useMapStore } from './mapStore';

beforeEach(() => {
  api.mockReset(); api.mockResolvedValue({});
  useMapStore.setState((s) => ({
    activeMapId: 'm1', undoStack: [],
    map: {
      ...s.map, id: 'm1',
      systems: ['home', 'a', 'b'].map((id) => ({ id, name: id, position: { x: 0, y: 0 } })) as never,
      connections: [
        { id: 'ha', sourceId: 'home', targetId: 'a', broken: true },
        { id: 'ab', sourceId: 'a', targetId: 'b' },
      ] as never,
    },
  }));
});
const sent = () => api.mock.calls.filter(([, o]) => o?.method === 'DELETE').map(([url, o]) => [url, JSON.parse(o.body)]);

describe('removing systems', () => {
  it('a sweep asks for the far signatures to go, and names the linked systems going too', () => {
    useMapStore.getState().removeSystems(['a', 'b'], 'delete');
    expect(sent()).toEqual([
      ['/api/maps/m1/systems/a', { farSigs: 'delete', alsoRemoving: ['b'] }],
      ['/api/maps/m1/systems/b', { farSigs: 'delete', alsoRemoving: ['a'] }],
    ]);
    expect(useMapStore.getState().map.systems.map((s) => s.id)).toEqual(['home']);
  });

  it('a delete by hand only clears where they lead', () => {
    useMapStore.getState().removeSystem('a');
    expect(sent()).toEqual([['/api/maps/m1/systems/a', { farSigs: 'clear', alsoRemoving: [] }]]);
  });
});
