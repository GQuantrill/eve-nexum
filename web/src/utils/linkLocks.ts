// "Constraints": pinning link ends to a side of a system.
//
// Each system has four sides a link can attach to. Shift + drag from a side
// moves one link end to another side of the same system; Shift + double-click
// on a side locks its links there, so moving systems, Optimize, Tidy,
// Untangle and Redraw leave them be:
//   1st: the link last created or moved (orange dot: some locked),
//   again: every link on that side (red dot: all locked),
//   again: unlocks them all (normal dot).
import { useMapStore, type UndoCommand } from '../store/mapStore';
import type { MapConnection } from '../types';
import type { Side } from '../components/map/edgeUtils';
import { lastEditedLink, noteLinkEdited } from './lastEditedLink';

export const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];
export type SideLock = 'none' | 'some' | 'all';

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

const isLocked = (e: End) => !!(e.end === 'source' ? e.conn.sourceHandleLocked : e.conn.targetHandleLocked);
const lockPatch = (e: End, locked: boolean) =>
  e.end === 'source' ? { sourceHandleLocked: locked } : { targetHandleLocked: locked };

/** The lock state of each side of a system, as "top:some,right:all" (a
 *  string, so a store selector stays stable). Sides with nothing locked are
 *  left out. */
export function sideLocksKey(connections: MapConnection[], systemId: string): string {
  const parts: string[] = [];
  for (const side of SIDES) {
    const ends = endsAt(connections, systemId, side);
    const n = ends.filter(isLocked).length;
    if (n) parts.push(`${side}:${n === ends.length ? 'all' : 'some'}`);
  }
  return parts.join(',');
}

export function parseSideLocks(key: string): Partial<Record<Side, SideLock>> {
  const out: Partial<Record<Side, SideLock>> = {};
  for (const p of key ? key.split(',') : []) {
    const [side, state] = p.split(':');
    out[side as Side] = state as SideLock;
  }
  return out;
}

/** Shift + double-click on a side: lock the last edited link there, then all
 *  of them, then unlock. Returns the new state, or null if the side is empty. */
export function cycleSideLock(systemId: string, side: Side): SideLock | null {
  const { map, updateConnection } = useMapStore.getState();
  const ends = endsAt(map.connections, systemId, side);
  if (!ends.length) return null;
  const locked = ends.filter(isLocked).length;
  if (locked === 0) {
    // The link last created or moved, if it's on this side; else the newest.
    const lastId = lastEditedLink();
    const pick = ends.find((e) => e.conn.id === lastId)
      ?? [...ends].sort((a, b) => (b.conn.createdAt ?? '').localeCompare(a.conn.createdAt ?? ''))[0];
    updateConnection(pick.conn.id, lockPatch(pick, true));
    return ends.length === 1 ? 'all' : 'some';
  }
  const lockAll = locked < ends.length;
  for (const e of ends) if (isLocked(e) !== lockAll) updateConnection(e.conn.id, lockPatch(e, lockAll));
  return lockAll ? 'all' : 'none';
}

/** Shift + drag: move the link ends on `from` to `to` on the same system --
 *  all the unlocked ones, or just the selected link if it's one of them.
 *  Locked ends stay. One undo step puts them all back. Returns how many
 *  moved. */
export function moveLinkEnd(systemId: string, from: Side, to: Side): number {
  if (from === to) return 0;
  const { map, updateConnection, selectedConnectionId } = useMapStore.getState();
  const ends = endsAt(map.connections, systemId, from).filter((e) => !isLocked(e));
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
  noteLinkEdited(moving[moving.length - 1].conn.id);
  return moving.length;
}

/** Right-click on a link: lock or unlock both its ends. */
export function setLinkLocked(connId: string, locked: boolean): void {
  useMapStore.getState().updateConnection(connId, { sourceHandleLocked: locked, targetHandleLocked: locked });
}
