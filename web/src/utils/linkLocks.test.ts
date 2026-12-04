import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/client', () => ({ api: vi.fn().mockResolvedValue({}), apiUrl: (p: string) => p }));

import { useMapStore } from '../store/mapStore';
import { cycleSideLock, moveLinkEnd, sideLocksKey } from './linkLocks';
import { routeHandles } from '../components/map/edgeUtils';
import { noteLinkEdited } from './lastEditedLink';
import type { MapConnection } from '../types';

const sys = (id: string, x: number, y: number) =>
  ({ id, name: id, systemClass: 'C3', eveSystemId: 1, position: { x, y }, isHome: false, locked: false } as never);
const link = (id: string, targetId: string, sourceHandle: string, createdAt: string) =>
  ({ id, sourceId: 'home', targetId, sourceHandle, targetHandle: 'left', createdAt } as unknown as MapConnection);

const conns = () => useMapStore.getState().map.connections;

beforeEach(() => {
  useMapStore.setState((s) => ({
    activeMapId: 'm1',
    selectedConnectionId: null,
    map: {
      ...s.map, id: 'm1',
      systems: [sys('home', 0, 0), sys('a', 300, -400), sys('b', 300, 0), sys('c', 300, 400)],
      connections: [
        link('ca', 'a', 'top', '2026-01-01'),
        link('cb', 'b', 'right', '2026-01-02'),
        link('cc', 'c', 'bottom', '2026-01-03'),
      ],
    },
  }));
});

describe('flower link sides', () => {
  it('sends every branch off the growth side, whatever the angle', () => {
    expect(routeHandles({}, { x: 0, y: 0 }, { x: 300, y: -400 }, 'east')).toEqual({ sourceHandle: 'right', targetHandle: 'left' });
    expect(routeHandles({}, { x: 0, y: 0 }, { x: 300, y: -400 }, null)).toEqual({ sourceHandle: 'top', targetHandle: 'bottom' });
    // Same column: the facing side, as before.
    expect(routeHandles({}, { x: 0, y: 0 }, { x: 10, y: 400 }, 'east')).toEqual({ sourceHandle: 'bottom', targetHandle: 'top' });
  });

  it('leaves a locked end where it is', () => {
    expect(routeHandles({ sourceHandle: 'top', sourceHandleLocked: true }, { x: 0, y: 0 }, { x: 300, y: 0 }, 'east'))
      .toEqual({ sourceHandle: 'top', targetHandle: 'left' });
  });
});

describe('moving and locking link ends', () => {
  it('Shift + drag moves one link end to another side of the system', () => {
    expect(moveLinkEnd('home', 'top', 'right')).toBe(1);
    expect(conns().find((c) => c.id === 'ca')!.sourceHandle).toBe('right');
    expect(moveLinkEnd('home', 'top', 'right')).toBe(0); // nothing left on top
  });

  it('moves every unlocked link on the side, in one undo step', async () => {
    const before = useMapStore.getState().undoStack.length;
    expect(moveLinkEnd('home', 'top', 'right')).toBe(1);
    expect(moveLinkEnd('home', 'right', 'bottom')).toBe(2); // ca and cb
    expect(conns().filter((c) => c.sourceHandle === 'bottom').map((c) => c.id).sort()).toEqual(['ca', 'cb', 'cc']);
    expect(useMapStore.getState().undoStack.length).toBe(before + 2);
  });

  it('moves only the selected link when one on the side is selected', () => {
    moveLinkEnd('home', 'top', 'right');
    useMapStore.setState({ selectedConnectionId: 'cb' });
    expect(moveLinkEnd('home', 'right', 'bottom')).toBe(1);
    expect(conns().find((c) => c.id === 'cb')!.sourceHandle).toBe('bottom');
    expect(conns().find((c) => c.id === 'ca')!.sourceHandle).toBe('right');
  });

  it('locks the last edited link, then all of them, then unlocks', () => {
    moveLinkEnd('home', 'top', 'right');      // ca now on right, last edited
    expect(cycleSideLock('home', 'right')).toBe('some');
    expect(conns().find((c) => c.id === 'ca')!.sourceHandleLocked).toBe(true);
    expect(conns().find((c) => c.id === 'cb')!.sourceHandleLocked).toBeFalsy();
    expect(sideLocksKey(conns(), 'home')).toBe('right:some');

    expect(cycleSideLock('home', 'right')).toBe('all');
    expect(sideLocksKey(conns(), 'home')).toBe('right:all');

    expect(cycleSideLock('home', 'right')).toBe('none');
    expect(sideLocksKey(conns(), 'home')).toBe('');
  });

  it('falls back to the newest link on that side when the last edited is elsewhere', () => {
    noteLinkEdited('cc');
    moveLinkEnd('home', 'top', 'right');
    noteLinkEdited('cc');
    cycleSideLock('home', 'right');
    // ca (moved here) and cb share the side; cb is newer.
    expect(conns().find((c) => c.id === 'cb')!.sourceHandleLocked).toBe(true);
  });

  it('a locked end is not moved', () => {
    cycleSideLock('home', 'top'); // the only link there: all locked
    expect(moveLinkEnd('home', 'top', 'right')).toBe(0);
  });
});
