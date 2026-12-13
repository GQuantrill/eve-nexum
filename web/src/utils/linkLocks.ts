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
import { useMapStore, type UndoCommand } from '../store/mapStore';
import type { MapConnection } from '../types';
import type { Side } from '../components/map/edgeUtils';

interface End { conn: MapConnection; end: 'source' | 'target' }

/** The link ends attached to `side` of system `systemId`. */
export function endsAt(connections: MapConnection[], systemId: string, side: Side): End[] {
  const out: End[] = [];
  for (const c of connections) {
    if (c.sourceId === systemId && c.sourceHandle === side) out.push({ conn: c, end: 'source' });
    if (c.targetId === systemId && c.targetHandle === side) out.push({ conn: c, end: 'target' });
  }
  return out;
}

/** The link itself is locked (right-click > Lock link ends). */
const isLinkLocked = (e: End) => !!(e.end === 'source' ? e.conn.sourceHandleLocked : e.conn.targetHandleLocked);

const lockedSidesOf = (systemId: string): string[] =>
  useMapStore.getState().map.systems.find((s) => s.id === systemId)?.lockedSides ?? [];

/** Shift + double-click on a dot: lock or unlock that side. Returns true if
 *  it's now locked. */
export function toggleSideLock(systemId: string, side: Side): boolean {
  const cur = lockedSidesOf(systemId);
  const locked = !cur.includes(side);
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
    updateConnection(e.conn.id, e.end === 'source' ? { sourceHandle: to } : { targetHandle: to });
  }
  // updateConnection pushes one undo entry each: fold them into one.
  if (moving.length > 1) {
    const stack = useMapStore.getState().undoStack;
    const cmd: UndoCommand = { type: 'batch', commands: stack.slice(-moving.length) };
    useMapStore.setState({ undoStack: [...stack.slice(0, -moving.length), cmd] });
  }
  return moving.length;
}

/** Shift + click on a dot with a link selected: move that link's end on this
 *  system to the clicked side. 'none' when no selected link ends here,
 *  'locked' when its end is held (the link, or the side it's on), 0 when it's
 *  already there, else 1. */
export function moveSelectedLinkTo(systemId: string, to: Side): number | 'none' | 'locked' {
  const { map, updateConnection, selectedConnectionId } = useMapStore.getState();
  const c = map.connections.find((x) => x.id === selectedConnectionId);
  if (!c) return 'none';
  // A link from a system to itself has two ends here: which one is meant
  // can't be told from a click.
  const end = c.sourceId === systemId && c.targetId !== systemId ? 'source'
    : c.targetId === systemId && c.sourceId !== systemId ? 'target' : null;
  if (!end) return 'none';
  const from = end === 'source' ? c.sourceHandle : c.targetHandle;
  if (from === to) return 0;
  if (isLinkLocked({ conn: c, end }) || (from && lockedSidesOf(systemId).includes(from))) return 'locked';
  updateConnection(c.id, end === 'source' ? { sourceHandle: to } : { targetHandle: to });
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
  const end = c.sourceId === systemId && c.sourceHandle === side ? 'source'
    : c.targetId === systemId && c.targetHandle === side ? 'target' : null;
  if (!end) return null;
  const locked = !isLinkLocked({ conn: c, end });
  updateConnection(c.id, end === 'source' ? { sourceHandleLocked: locked } : { targetHandleLocked: locked });
  return locked;
}

/** The sides of `systemId` holding at least one locked link end, as a
 *  sorted, comma-joined string (stable for a store selector). */
export function lockedEndSides(connections: MapConnection[], systemId: string): string {
  const sides = new Set<string>();
  for (const c of connections) {
    if (c.sourceId === systemId && c.sourceHandleLocked && c.sourceHandle) sides.add(c.sourceHandle);
    if (c.targetId === systemId && c.targetHandleLocked && c.targetHandle) sides.add(c.targetHandle);
  }
  return [...sides].sort().join(',');
}

/** Right-click on a link: lock or unlock both its ends. */
export function setLinkLocked(connId: string, locked: boolean): void {
  useMapStore.getState().updateConnection(connId, { sourceHandleLocked: locked, targetHandleLocked: locked });
}
