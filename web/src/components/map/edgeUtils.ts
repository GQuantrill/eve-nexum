import type { InternalNode } from '@xyflow/react';
import { Position } from '@xyflow/react';
import type { XYPosition } from '@xyflow/react';

function getNodeIntersection(intersectionNode: InternalNode, targetNode: InternalNode): XYPosition {
  const { width: w = 0, height: h = 0 } = intersectionNode.measured ?? {};
  const hw = w / 2;
  const hh = h / 2;

  const x2 = intersectionNode.internals.positionAbsolute.x + hw;
  const y2 = intersectionNode.internals.positionAbsolute.y + hh;
  const x1 = targetNode.internals.positionAbsolute.x + hw;
  const y1 = targetNode.internals.positionAbsolute.y + hh;

  const xx1 = (x1 - x2) / (2 * hw) - (y1 - y2) / (2 * hh);
  const yy1 = (x1 - x2) / (2 * hw) + (y1 - y2) / (2 * hh);
  const a   = 1 / (Math.abs(xx1) + Math.abs(yy1) || 1);
  const xx3 = a * xx1;
  const yy3 = a * yy1;

  return {
    x: hw * (xx3 + yy3) + x2,
    y: hh * (-xx3 + yy3) + y2,
  };
}

function getEdgePosition(node: InternalNode, point: XYPosition): Position {
  const nx = Math.round(node.internals.positionAbsolute.x);
  const ny = Math.round(node.internals.positionAbsolute.y);
  const px = Math.round(point.x);
  const py = Math.round(point.y);
  const w  = node.measured?.width  ?? 0;
  const h  = node.measured?.height ?? 0;

  if (px <= nx + 1)         return Position.Left;
  if (px >= nx + w - 1)     return Position.Right;
  if (py <= ny + 1)         return Position.Top;
  if (py >= ny + h - 1)     return Position.Bottom;
  return Position.Top;
}

export function getEdgeParams(source: InternalNode, target: InternalNode) {
  const sp = getNodeIntersection(source, target);
  const tp = getNodeIntersection(target, source);
  return {
    sx: sp.x, sy: sp.y, sourcePos: getEdgePosition(source, sp),
    tx: tp.x, ty: tp.y, targetPos: getEdgePosition(target, tp),
  };
}

// Picks the source/target handle pair ('top'|'right'|'bottom'|'left') for a
// connection laid out between two positions. Used both by drag-stop auto-
// routing in MapCanvas and the "Optimize Connections" button in MapSidebar.
export function pickHandles(
  src: { x: number; y: number },
  tgt: { x: number; y: number },
): { sourceHandle: 'top' | 'right' | 'bottom' | 'left'; targetHandle: 'top' | 'right' | 'bottom' | 'left' } {
  const dx = tgt.x - src.x;
  const dy = tgt.y - src.y;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  if (horizontal) {
    return dx >= 0
      ? { sourceHandle: 'right', targetHandle: 'left' }
      : { sourceHandle: 'left',  targetHandle: 'right' };
  }
  return dy >= 0
    ? { sourceHandle: 'bottom', targetHandle: 'top' }
    : { sourceHandle: 'top',    targetHandle: 'bottom' };
}

export type Side = 'top' | 'right' | 'bottom' | 'left';
const SIDES = new Set<string>(['top', 'right', 'bottom', 'left']);

/** The sides a link should attach to, for systems at `src` and `tgt`:
 *  - an end locked to its side (Shift + double-click) stays there;
 *  - on a flower map (`flowerDir`) a link to a system further along the
 *    growth direction always leaves from the outward side and arrives on the
 *    inward one, so all of a system's branches come off one side;
 *  - otherwise whichever side faces the other system (pickHandles). */
export function routeHandles(
  conn: {
    sourceId?: string; targetId?: string;
    sourceHandle?: string | null; targetHandle?: string | null;
    sourceHandleLocked?: boolean; targetHandleLocked?: boolean;
  },
  src: { x: number; y: number },
  tgt: { x: number; y: number },
  flowerDir: 'east' | 'south' | 'west' | 'north' | null = null,
  sideLocks?: SideLocks,
): { sourceHandle: Side; targetHandle: Side } {
  let picked = pickHandles(src, tgt);
  if (flowerDir) {
    const horizontal = flowerDir === 'east' || flowerDir === 'west';
    const d = horizontal ? tgt.x - src.x : tgt.y - src.y;
    // A system in the same column (a cross-link, or one placed by hand) keeps
    // the facing side.
    if (Math.abs(d) >= FLOWER_MIN_STEP) {
      picked = horizontal
        ? (d > 0 ? { sourceHandle: 'right', targetHandle: 'left' } : { sourceHandle: 'left', targetHandle: 'right' })
        : (d > 0 ? { sourceHandle: 'bottom', targetHandle: 'top' } : { sourceHandle: 'top', targetHandle: 'bottom' });
    }
  }
  // An end stays where it is if the link is locked, or if it's on a locked
  // side of its system.
  const keep = (handle: string | null | undefined, linkLocked: boolean | undefined, sysId: string | undefined) =>
    !!handle && SIDES.has(handle) && (!!linkLocked || (!!sysId && !!sideLocks?.get(sysId)?.includes(handle)));
  return {
    sourceHandle: keep(conn.sourceHandle, conn.sourceHandleLocked, conn.sourceId) ? conn.sourceHandle as Side : picked.sourceHandle,
    targetHandle: keep(conn.targetHandle, conn.targetHandleLocked, conn.targetId) ? conn.targetHandle as Side : picked.targetHandle,
  };
}

/** Each system's locked sides, for routeHandles. Only systems with some. */
export type SideLocks = Map<string, readonly string[]>;
export function sideLocksOf(systems: { id: string; lockedSides?: string[] }[]): SideLocks {
  const m: SideLocks = new Map();
  for (const s of systems) if (s.lockedSides?.length) m.set(s.id, s.lockedSides);
  return m;
}
/** Closer than this along the growth axis counts as the same column. */
const FLOWER_MIN_STEP = 60;
