import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/client', () => ({ api: vi.fn().mockResolvedValue({}), apiUrl: (p: string) => p }));

import { useMapStore } from '../store/mapStore';
import { toggleSideLock, toggleSelectedEndLock, lockedEndSides, moveLinkEnd, moveSelectedLinkTo, setLinkLocked } from './linkLocks';
import { routeHandles, sideLocksOf } from '../components/map/edgeUtils';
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

  it('leaves a locked link end where it is', () => {
    expect(routeHandles({ sourceHandle: 'top', sourceHandleLocked: true }, { x: 0, y: 0 }, { x: 300, y: 0 }, 'east'))
      .toEqual({ sourceHandle: 'top', targetHandle: 'left' });
  });

  it('leaves an end on a locked side of its system where it is', () => {
    const locks = sideLocksOf([{ id: 'home', lockedSides: ['top'] }]);
    const c = { sourceId: 'home', targetId: 'x', sourceHandle: 'top', targetHandle: 'bottom' };
    expect(routeHandles(c, { x: 0, y: 0 }, { x: 300, y: 0 }, 'east', locks))
      .toEqual({ sourceHandle: 'top', targetHandle: 'left' });
    // Not on the locked side: picked as usual.
    expect(routeHandles({ ...c, sourceHandle: 'bottom' }, { x: 0, y: 0 }, { x: 300, y: 0 }, 'east', locks))
      .toEqual({ sourceHandle: 'right', targetHandle: 'left' });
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

  it('Shift + double-click locks the side, again unlocks it', () => {
    expect(toggleSideLock('home', 'right')).toBe(true);
    expect(useMapStore.getState().map.systems.find((x) => x.id === 'home')!.lockedSides).toEqual(['right']);
    expect(toggleSideLock('home', 'right')).toBe(false);
    expect(useMapStore.getState().map.systems.find((x) => x.id === 'home')!.lockedSides).toEqual([]);
  });

  it('nothing moves off a locked side', () => {
    toggleSideLock('home', 'top');
    expect(moveLinkEnd('home', 'top', 'right')).toBe('locked');
    expect(conns().find((c) => c.id === 'ca')!.sourceHandle).toBe('top');
  });

  it('a locked link is not moved', () => {
    setLinkLocked('ca', true);
    expect(moveLinkEnd('home', 'top', 'right')).toBe(0);
  });
});

describe('Shift + click a dot with a link selected', () => {
  it('moves just that link end on the clicked system', () => {
    useMapStore.setState({ selectedConnectionId: 'cb' });
    expect(moveSelectedLinkTo('home', 'left')).toBe(1);
    expect(conns().find((c) => c.id === 'cb')!.sourceHandle).toBe('left');
    expect(conns().find((c) => c.id === 'ca')!.sourceHandle).toBe('top');
    // The other end, on its own system.
    expect(moveSelectedLinkTo('b', 'top')).toBe(1);
    expect(conns().find((c) => c.id === 'cb')!.targetHandle).toBe('top');
  });

  it('needs a selected link that ends on that system', () => {
    expect(moveSelectedLinkTo('home', 'left')).toBe('none');
    useMapStore.setState({ selectedConnectionId: 'cb' });
    expect(moveSelectedLinkTo('a', 'top')).toBe('none');
    expect(moveSelectedLinkTo('home', 'right')).toBe(0);
  });

  it('respects a locked link and a locked side', () => {
    useMapStore.setState({ selectedConnectionId: 'cb' });
    toggleSideLock('home', 'right');
    expect(moveSelectedLinkTo('home', 'left')).toBe('locked');
    toggleSideLock('home', 'right');
    setLinkLocked('cb', true);
    expect(moveSelectedLinkTo('home', 'left')).toBe('locked');
    expect(conns().find((c) => c.id === 'cb')!.sourceHandle).toBe('right');
  });

  it('locks just the selected link end on the side clicked', () => {
    useMapStore.setState({ selectedConnectionId: 'cb' });
    // Not where the selected link ends: the gesture locks the side instead.
    expect(toggleSelectedEndLock('home', 'top')).toBeNull();
    expect(toggleSelectedEndLock('a', 'left')).toBeNull();
    expect(toggleSelectedEndLock('home', 'right')).toBe(true);
    const cb = conns().find((c) => c.id === 'cb')!;
    expect(cb.sourceHandleLocked).toBe(true);
    expect(cb.targetHandleLocked).toBeFalsy();
    expect(lockedEndSides(conns(), 'home')).toBe('right');
    expect(lockedEndSides(conns(), 'b')).toBe('');
    // Held: Shift + click can't move it, nor Shift + drag; the others still move.
    expect(moveSelectedLinkTo('home', 'left')).toBe('locked');
    useMapStore.setState({ selectedConnectionId: null });
    expect(moveLinkEnd('home', 'right', 'left')).toBe(0);
    expect(moveLinkEnd('home', 'top', 'left')).toBe(1);
    useMapStore.setState({ selectedConnectionId: 'cb' });
    expect(toggleSelectedEndLock('home', 'right')).toBe(false);
    expect(lockedEndSides(conns(), 'home')).toBe('');
  });

  it('shows both ends of a link locked from its menu', () => {
    setLinkLocked('cc', true);
    expect(lockedEndSides(conns(), 'home')).toBe('bottom');
    expect(lockedEndSides(conns(), 'c')).toBe('left');
  });
});
