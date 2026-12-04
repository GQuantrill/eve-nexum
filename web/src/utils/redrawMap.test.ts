import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../api/client', () => ({ api: vi.fn().mockResolvedValue({}), apiUrl: (p: string) => p }));

import { useMapStore } from '../store/mapStore';
import { scheduleAutoRedraw } from './redrawMap';

const sys = (id: string, x: number, y: number, isHome = false) =>
  ({ id, name: id, systemClass: 'C3', eveSystemId: 1, position: { x, y }, isHome, locked: false } as never);

function seed(autoRedraw: boolean) {
  useMapStore.setState((s) => ({
    activeMapId: 'm1',
    map: {
      ...s.map, id: 'm1', autoRedraw, placementPattern: 'flower', placementDirection: 'east',
      systems: [sys('home', 0, 0, true), sys('a', 900, 900)],
      connections: [{ id: 'c1', sourceId: 'home', targetId: 'a', sourceHandle: null, targetHandle: null } as never],
    },
  }));
}
const posA = () => useMapStore.getState().map.systems.find((s) => s.id === 'a')!.position;

describe('auto-redraw after a jump', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('redraws a map that has it on', () => {
    seed(true);
    scheduleAutoRedraw();
    vi.advanceTimersByTime(2000);
    expect(posA()).not.toEqual({ x: 900, y: 900 });
    expect(posA().y).toBe(0); // level with home, one column out
  });

  it('leaves a map without it alone', () => {
    seed(false);
    scheduleAutoRedraw();
    vi.advanceTimersByTime(2000);
    expect(posA()).toEqual({ x: 900, y: 900 });
  });
});

describe('the map layout overrides the pilot', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it('uses the map pattern and direction when the map sets one', async () => {
    const { effectivePlacement } = await import('../hooks/useLocationTracking');
    expect(effectivePlacement({ placementPattern: 'flower', placementDirection: 'south' }))
      .toEqual({ pattern: 'flower', direction: 'south' });
    // Left to the pilot: their own settings (defaults here).
    expect(effectivePlacement({ placementPattern: '' })).toEqual({ pattern: 'clockwise', direction: 'east' });
  });

  it('only auto-redraws a flower map', () => {
    seed(true);
    useMapStore.setState((s) => ({ map: { ...s.map, placementPattern: 'clockwise' } }));
    scheduleAutoRedraw();
    vi.advanceTimersByTime(2000);
    expect(posA()).toEqual({ x: 900, y: 900 });
  });
});
