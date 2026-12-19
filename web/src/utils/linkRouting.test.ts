// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'node:module';

vi.mock('../api/client', () => ({ api: vi.fn().mockResolvedValue({}), apiUrl: (p: string) => p }));

import { useMapStore } from '../store/mapStore';
import { routeLinks, routedSides, clearLinkRoutes, sideAt, placeLabels, type RouteBox, type RouteLink } from './linkRouting';
import { moveLinkEnd, moveSelectedLinkTo, toggleSideLock, toggleSelectedEndLock, setLinkLocked } from './linkLocks';

// The app loads the .wasm by URL; here it is read from disk.
vi.mock('libavoid-js', async () => {
  const dir = createRequire(import.meta.url).resolve('libavoid-js').replace(/[^/]+$/, '');
  const { AvoidLib } = await import(/* @vite-ignore */ `${dir}index-node.mjs`);
  return { AvoidLib: { load: () => AvoidLib.load(`${dir}libavoid.wasm`), getInstance: () => AvoidLib.getInstance() } };
});

const box = (id: string, x: number, y: number): RouteBox => ({ id, x, y, w: 160, h: 110 });
const boxes = [box('home', 0, 0), box('a', 400, -300), box('b', 400, 0)];
const link = (over: Partial<RouteLink> = {}): RouteLink =>
  ({ id: 'ca', source: 'home', target: 'a', sourceSide: 'right', targetSide: 'left', ...over });

beforeEach(() => {
  clearLinkRoutes();
  useMapStore.setState((s) => ({
    activeMapId: 'm1', selectedConnectionId: null, undoStack: [],
    map: {
      ...s.map, id: 'm1',
      systems: ['home', 'a', 'b'].map((id) => ({ id, name: id, systemClass: 'C3', position: { x: 0, y: 0 } })) as never,
      connections: [
        { id: 'ca', sourceId: 'home', targetId: 'a', sourceHandle: 'right', targetHandle: 'left' },
        { id: 'cb', sourceId: 'home', targetId: 'b', sourceHandle: 'right', targetHandle: 'left' },
      ] as never,
    },
  }));
});
const conn = (id: string) => useMapStore.getState().map.connections.find((c) => c.id === id)!;
const routeBoth = () => routeLinks(boxes, [link(), link({ id: 'cb', target: 'b' })]);

describe('routing with held ends', () => {
  it('lets the router pick a side for a free end', async () => {
    await routeLinks(boxes, [link()]);
    expect(routedSides('ca')).toEqual({ source: 'top', target: 'left' });
  });

  it.each(['top', 'right', 'bottom', 'left'] as const)('keeps a held end on the %s', async (side) => {
    await routeLinks(boxes, [link({ sourceSide: side, sourceHeld: true }), link({ id: 'free' })]);
    expect(routedSides('ca')!.source).toBe(side);
    expect(routedSides('free')!.source).toBe('top');
  });

  it('holds both ends at once', async () => {
    await routeLinks(boxes, [link({ sourceSide: 'bottom', sourceHeld: true, targetSide: 'right', targetHeld: true })]);
    expect(routedSides('ca')).toEqual({ source: 'bottom', target: 'right' });
  });

  it('tells which side a point is on', () => {
    expect(sideAt(boxes[0], { x: 85, y: 0 })).toBe('top');
    expect(sideAt(boxes[0], { x: 160, y: 56 })).toBe('right');
  });
});

describe('label spots', () => {
  const across = (y: number) => [{ x: 200, y }, { x: 600, y }];
  it('takes the middle of the longest run when it is clear', () => {
    expect(placeLabels([across(0)], [])).toEqual([{ x: 400, y: 0 }]);
  });
  it('moves along for a link running beside another', () => {
    const [a, b] = placeLabels([across(0), across(10)], []);
    expect(Math.abs(a.x - b.x) >= 64).toBe(true);
    expect(b.y).toBe(10);
  });
  it('keeps off a system when it can', () => {
    const [p] = placeLabels([across(0)], [{ id: 's', x: 380, y: -20, w: 40, h: 40 }]);
    expect(p.x).not.toBe(400);
  });
  it('still gives every link a spot on a crowded map', () => {
    expect(placeLabels(Array.from({ length: 20 }, () => across(0)), []).every((p) => p.y === 0)).toBe(true);
  });
});

describe('link gestures on a routed map', () => {
  it('moves and holds the selected end, even to the side already saved', async () => {
    await routeBoth(); // drawn from the top, saved as right
    useMapStore.setState({ selectedConnectionId: 'ca' });
    expect(moveSelectedLinkTo('home', 'right')).toBe(1);
    expect(conn('ca')).toMatchObject({ sourceHandle: 'right', sourceHandleLocked: true });
    // It can be moved again without unlocking it first.
    expect(moveSelectedLinkTo('home', 'bottom')).toBe(1);
    expect(conn('ca')).toMatchObject({ sourceHandle: 'bottom', sourceHandleLocked: true });
  });

  it('Shift + drag takes the links drawn on the dot', async () => {
    await routeBoth();
    expect(moveLinkEnd('home', 'top', 'left')).toBe(1);
    expect(conn('ca')).toMatchObject({ sourceHandle: 'left', sourceHandleLocked: true });
    expect(conn('cb').sourceHandle).toBe('right');
  });

  it('locking a side holds the links drawn on it, not ones drawn elsewhere', async () => {
    await routeBoth();
    expect(toggleSideLock('home', 'right')).toBe(true);
    expect(conn('cb').sourceHandle).toBe('right');
    expect(conn('ca').sourceHandle).toBe('top');
  });

  it('locks an end, or both, on the sides they are drawn on', async () => {
    await routeBoth();
    useMapStore.setState({ selectedConnectionId: 'ca' });
    expect(toggleSelectedEndLock('home', 'top')).toBe(true);
    expect(conn('ca')).toMatchObject({ sourceHandle: 'top', sourceHandleLocked: true });
    setLinkLocked('ca', true);
    expect(conn('ca')).toMatchObject({ sourceHandle: 'top', targetHandle: 'left', targetHandleLocked: true });
  });
});
