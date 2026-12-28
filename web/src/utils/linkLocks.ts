// "Constraints": keeping links on a chosen side of a system.
//
// Each system has four side dots a link can attach to.
//   Shift + drag from a dot to another dot of the same system moves its links
//   there (all of them, or just the selected link).
//   Shift + click on a dot, with a link selected, moves that link's end on
//   this system to the dot -- picking one link out of many on a side.
//   Shift + double-click on a dot locks that side (red dot): every link on it
//   -- including ones added later -- stays there when systems move and through
//   Optimize, Tidy, Untangle and Redraw. Again unlocks it.
//   With a link selected, Shift + double-click on the dot its end is on locks
//   just that end (orange dot: some of the side's links are held).
//   Right-click a link > Lock link ends pins that one link at both its ends.
// With "Route links around systems" on, the router draws each unlocked end on
// whichever side suits it. The gestures then go by the side a link is drawn
// on, not the one saved, and an end moved by hand is locked where it was put,
// or the router would take it straight back.
import { useMapStore, type UndoCommand } from '../store/mapStore';
import type { MapConnection } from '../types';
import type { Side } from '../components/map/edgeUtils';
import { routedSides } from './linkRouting';

interface End { conn: MapConnection; end: 'source' | 'target' }

/** The side a link's end is drawn on: the router's pick for a routed link,
 *  else the saved one. */
function shownSide({ conn, end }: End): string | null | undefined {
  return routedSides(conn.id)?.[end] ?? (end === 'source' ? conn.sourceHandle : conn.targetHandle);
}

/** The change that puts an end on `side`, locked there if given. */
const endOn = (end: End['end'], side: string | null | undefined, locked?: boolean): Partial<MapConnection> => ({
  ...(side ? (end === 'source' ? { sourceHandle: side } : { targetHandle: side }) : {}),
  ...(locked === undefined ? {} : end === 'source' ? { sourceHandleLocked: locked } : { targetHandleLocked: locked }),
});

/** updateConnection pushes one undo entry each: fold the last `n` into one. */
function foldUndo(n: number): void {
  if (n < 2) return;
  const stack = useMapStore.getState().undoStack;
  const cmd: UndoCommand = { type: 'batch', commands: stack.slice(-n) };
  useMapStore.setState({ undoStack: [...stack.slice(0, -n), cmd] });
}

/** The link ends shown on `side` of system `systemId`. */
export function endsAt(connections: MapConnection[], systemId: string, side: Side): End[] {
  const out: End[] = [];
  for (const c of connections) {
    if (c.sourceId === systemId && shownSide({ conn: c, end: 'source' }) === side) out.push({ conn: c, end: 'source' });
    if (c.targetId === systemId && shownSide({ conn: c, end: 'target' }) === side) out.push({ conn: c, end: 'target' });
  }
  return out;
}

/** The link itself is locked (right-click > Lock link ends). */
const isLinkLocked = (e: End) => !!(e.end === 'source' ? e.conn.sourceHandleLocked : e.conn.targetHandleLocked);

const lockedSidesOf = (systemId: string): string[] =>
  useMapStore.getState().map.systems.find((s) => s.id === systemId)?.lockedSides ?? [];

/** Before `side` is locked: save the side each routed link is drawn on, so the
 *  lock holds the links seen there and doesn't pull in ones drawn elsewhere. */
function saveShownSides(systemId: string, side: Side): void {
  const { map, updateConnection } = useMapStore.getState();
  let n = 0;
  for (const c of map.connections) {
    for (const end of ['source', 'target'] as const) {
      if ((end === 'source' ? c.sourceId : c.targetId) !== systemId) continue;
      const saved = end === 'source' ? c.sourceHandle : c.targetHandle;
      const shown = shownSide({ conn: c, end });
      if (shown === saved || (shown !== side && saved !== side)) continue;
      updateConnection(c.id, endOn(end, shown));
      n++;
    }
  }
  foldUndo(n);
}

/** Shift + double-click on a dot: lock or unlock that side. Returns true if
 *  it's now locked. */
export function toggleSideLock(systemId: string, side: Side): boolean {
  const cur = lockedSidesOf(systemId);
  const locked = !cur.includes(side);
  if (locked) saveShownSides(systemId, side);
  useMapStore.getState().updateSystem(systemId, {
    lockedSides: locked ? [...cur, side] : cur.filter((s) => s !== side),
  });
  return locked;
}

/** Shift + drag: move the link ends on `from` to `to` on the same system --
 *  all of them, or just the selected link if it's one of them. Nothing moves
 *  off a locked side, nor a locked link. One undo step puts them all back.
 *  Returns how many moved, or 'locked' when the side is locked. */
export function moveLinkEnd(systemId: string, from: Side, to: Side): number | 'locked' {
  if (from === to) return 0;
  if (lockedSidesOf(systemId).includes(from)) return 'locked';
  const { map, updateConnection, selectedConnectionId } = useMapStore.getState();
  const ends = endsAt(map.connections, systemId, from).filter((e) => !isLinkLocked(e));
  if (!ends.length) return 0;
  const selected = ends.filter((e) => e.conn.id === selectedConnectionId);
  const moving = selected.length ? selected : ends;
  for (const e of moving) {
    updateConnection(e.conn.id, endOn(e.end, to, routedSides(e.conn.id) ? true : undefined));
  }
  foldUndo(moving.length);
  return moving.length;
}

/** Shift + click on a dot with a link selected: move that link's end on this
 *  system to the clicked side. 'none' when no selected link ends here,
 *  'locked' when its end is held (the link, or the side it's on), 0 when it's
 *  already there, else 1. A routed link's end can be moved while the link
 *  holds it, as moving it is what locked it. */
export function moveSelectedLinkTo(systemId: string, to: Side): number | 'none' | 'locked' {
  const { map, updateConnection, selectedConnectionId } = useMapStore.getState();
  const c = map.connections.find((x) => x.id === selectedConnectionId);
  if (!c) return 'none';
  // A link from a system to itself has two ends here: which one is meant
  // can't be told from a click.
  const end = c.sourceId === systemId && c.targetId !== systemId ? 'source'
    : c.targetId === systemId && c.sourceId !== systemId ? 'target' : null;
  if (!end) return 'none';
  const from = shownSide({ conn: c, end });
  const routed = !!routedSides(c.id);
  const held = isLinkLocked({ conn: c, end });
  if (from === to && (!routed || held)) return 0;
  if ((held && !routed) || (from && lockedSidesOf(systemId).includes(from))) return 'locked';
  updateConnection(c.id, endOn(end, to, routed ? true : undefined));
  return 1;
}

/** Shift + double-click on a dot with a link selected: lock or unlock just
 *  that link's end, if it's on this side of this system. Returns whether it's
 *  now locked, or null when the selected link has no end here (the gesture
 *  then locks the side instead). */
export function toggleSelectedEndLock(systemId: string, side: Side): boolean | null {
  const { map, updateConnection, selectedConnectionId } = useMapStore.getState();
  const c = map.connections.find((x) => x.id === selectedConnectionId);
  if (!c || c.sourceId === c.targetId) return null;
  const end = c.sourceId === systemId && shownSide({ conn: c, end: 'source' }) === side ? 'source'
    : c.targetId === systemId && shownSide({ conn: c, end: 'target' }) === side ? 'target' : null;
  if (!end) return null;
  const locked = !isLinkLocked({ conn: c, end });
  updateConnection(c.id, endOn(end, routedSides(c.id)?.[end], locked));
  return locked;
}

/** The sides of `systemId` holding at least one locked link end, as a
 *  sorted, comma-joined string (stable for a store selector). */
export function lockedEndSides(connections: MapConnection[], systemId: string): string {
  return lockedSidesIndex(connections).get(systemId) ?? '';
}

// Every node asks this on every store change, so it is worked out once per
// connections list (the store replaces the array whenever a link changes) for
// all systems together, instead of each node scanning every link each time.
const lockedSidesCache = new WeakMap<MapConnection[], Map<string, string>>();
function lockedSidesIndex(connections: MapConnection[]): Map<string, string> {
  let index = lockedSidesCache.get(connections);
  if (index) return index;
  const sides = new Map<string, Set<string>>();
  const add = (id: string, side: string) => {
    let set = sides.get(id);
    if (!set) { set = new Set(); sides.set(id, set); }
    set.add(side);
  };
  for (const c of connections) {
    if (c.sourceHandleLocked && c.sourceHandle) add(c.sourceId, c.sourceHandle);
    if (c.targetHandleLocked && c.targetHandle) add(c.targetId, c.targetHandle);
  }
  index = new Map([...sides].map(([id, set]) => [id, [...set].sort().join(',')]));
  lockedSidesCache.set(connections, index);
  return index;
}

/** Right-click on a link: lock or unlock both its ends. */
export function setLinkLocked(connId: string, locked: boolean): void {
  const shown = locked ? routedSides(connId) : undefined;
  useMapStore.getState().updateConnection(connId, {
    ...endOn('source', shown?.source, locked), ...endOn('target', shown?.target, locked),
  });
}
