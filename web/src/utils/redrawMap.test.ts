import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../api/client', () => ({ api: vi.fn().mockResolvedValue({}), apiUrl: (p: string) => p }));

import { useMapStore } from '../store/mapStore';
import { scheduleAutoRedraw, noteRemoteMove, redrawSteps } from './redrawMap';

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
    vi.advanceTimersByTime(5000);
    expect(posA()).not.toEqual({ x: 900, y: 900 });
    expect(posA().y).toBe(0); // level with home, one column out
  });

  it('leaves a map without it alone', () => {
    seed(false);
    scheduleAutoRedraw();
    vi.advanceTimersByTime(5000);
    expect(posA()).toEqual({ x: 900, y: 900 });
  });

  // The desktop app and a browser tab both tracking the same pilot: the
  // first to redraw wins, the other sees its moves arrive and stands down.
  it('stands down when another copy redraws first', () => {
    seed(true);
    scheduleAutoRedraw();
    noteRemoteMove();
    noteRemoteMove();
    vi.advanceTimersByTime(5000);
    expect(posA()).toEqual({ x: 900, y: 900 });
  });

  it('still redraws when someone drags a single system meanwhile', () => {
    seed(true);
    scheduleAutoRedraw();
    noteRemoteMove();
    vi.advanceTimersByTime(5000);
    expect(posA().y).toBe(0);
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
    vi.advanceTimersByTime(5000);
    expect(posA()).toEqual({ x: 900, y: 900 });
  });
});

describe('redraw spacing', () => {
  it('leaves room for the links along the way the chain grows', () => {
    // East/west: wide gap between columns, small one within a column.
    expect(redrawSteps('east', 210, 110)).toEqual({ stepX: 220 + 80, stepY: 120 + 100 });
    expect(redrawSteps('west', 210, 110)).toEqual({ stepX: 300, stepY: 220 });
    // Sig IDs off or links folded: shorter labels, the old 60px between rows.
    expect(redrawSteps('east', 210, 110, false)).toEqual({ stepX: 300, stepY: 180 });
    // North/south grow down/up the screen: the wide gap goes between rows.
    expect(redrawSteps('south', 210, 110)).toEqual({ stepX: 220 + 20, stepY: 120 + 80 });
    expect(redrawSteps('north', 210, 110)).toEqual({ stepX: 240, stepY: 200 });
  });
});
