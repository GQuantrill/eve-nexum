// Applying the flower tree layout (utils/flowerLayout.ts) to the live map:
// by hand from the "Redraw map" button, or on its own after each jump when
// the map has auto-redraw on.
import { useMapStore, getPlacementCell, type UndoCommand } from '../store/mapStore';
import { PLACEMENT_GAP, type PlacementDirection } from '../hooks/useLocationTracking';
import { flowerLayout } from './flowerLayout';
import { routeHandles, sideLocksOf } from '../components/map/edgeUtils';
import { isDesktop } from '../desktop/bridge';
import { readUserSetting } from '../hooks/useUserSetting';
import { LINK_SIG_IDS_KEY, CONN_INFO_KEY, type ConnInfoMode } from './linkSigIds';

const GRID = 20;
const ceilToGrid = (n: number) => Math.ceil(n / GRID) * GRID;
const roundToGrid = (n: number) => Math.round(n / GRID) * GRID;

export interface Redrawn {
  mapId: string;
  cmd: UndoCommand;
  prev: Map<string, { x: number; y: number }>;
}

/**
 * Spacing for a redraw. The links run between one hop and the next, so the
 * gap along the way the chain grows needs room for them and their labels;
 * systems side by side need less. Which of x and y that is turns with the
 * direction: north/south chains grow down the screen, and giving them the
 * east/west spacing squeezed every link into 20px.
 *
 * Systems stacked in a column (east/west) need more than side by side: a
 * node's label tab sits above it and its undived-hole pills hang below, so
 * one row's pills met the next row's label at 20px. And the links fanning
 * out to a column meet it halfway between rows, so their labels (sig IDs,
 * type, mass, life: about 100px tall) are only half a row apart -- at 60px
 * they ran into each other. 100px gives each one clear room. With sig IDs
 * on links turned off a label is two rows shorter, and folded links show
 * only a small marker; for either, 60px is enough.
 */
const SIDE_GAP = GRID;
const STACK_GAP = 5 * GRID;
const STACK_GAP_SHORT_LABELS = 3 * GRID;

export function redrawSteps(
  direction: PlacementDirection, w: number, h: number, tallLabels = true,
): { stepX: number; stepY: number } {
  const horizontal = direction === 'east' || direction === 'west';
  const stack = tallLabels ? STACK_GAP : STACK_GAP_SHORT_LABELS;
  return {
    stepX: ceilToGrid(w) + (horizontal ? PLACEMENT_GAP : SIDE_GAP),
    stepY: ceilToGrid(h) + (horizontal ? stack : PLACEMENT_GAP),
  };
}

/** Whether this pilot's link labels are full height: sig IDs shown, and
 *  links not folded to a marker. */
function tallLinkLabels(): boolean {
  return readUserSetting<boolean>(LINK_SIG_IDS_KEY, true)
    && readUserSetting<ConnInfoMode>(CONN_INFO_KEY, 'full') !== 'folded';
}

/** Redraw the active map as a tree. Null when nothing moved. With `undoable`
 *  the move goes on the undo stack as one step. */
export function redrawMap(direction: PlacementDirection, undoable = true): Redrawn | null {
  const { map, activeMapId: mapId, moveSystem, pushUndo, updateConnection, snapToGrid } = useMapStore.getState();
  if (!mapId) return null;
  const cell = getPlacementCell();
  const w = cell.w || 220;
  const h = cell.h || 120;
  const next = flowerLayout(map.systems, map.connections, { direction, ...redrawSteps(direction, w, h, tallLinkLabels()) });
  const prev = new Map<string, { x: number; y: number }>();
  const commands: UndoCommand[] = [];
  const final = new Map(map.systems.map((s) => [s.id, s.position]));
  for (const [id, p] of next) {
    const sys = map.systems.find((s) => s.id === id);
    if (!sys) continue;
    const to = snapToGrid ? { x: roundToGrid(p.x), y: roundToGrid(p.y) } : p;
    prev.set(id, sys.position);
    final.set(id, to);
    commands.push({ type: 'move_system', systemId: id, prevPosition: sys.position });
    moveSystem(id, to, { skipUndo: true });
  }
  // Every branch leaves its system from the side facing the growth direction
  // (unless an end is locked elsewhere), so a system's links share one side.
  // Those changes go in the same single undo step as the moves.
  // (updateConnection pushes one undo entry per call; take those back off.)
  let rehandled = 0;
  const sideLocks = sideLocksOf(map.systems);
  for (const c of map.connections) {
    const s = final.get(c.sourceId), t = final.get(c.targetId);
    if (!s || !t) continue;
    const h = routeHandles(c, s, t, direction, sideLocks);
    if (h.sourceHandle !== c.sourceHandle || h.targetHandle !== c.targetHandle) { updateConnection(c.id, h); rehandled++; }
  }
  if (rehandled) {
    const stack = useMapStore.getState().undoStack;
    commands.push(...stack.slice(-rehandled));
    useMapStore.setState({ undoStack: stack.slice(0, -rehandled) });
  }
  if (commands.length === 0) return null;
  const cmd: UndoCommand = { type: 'batch', commands };
  if (undoable) pushUndo(cmd);
  return { mapId, cmd, prev };
}

// After a jump, wait a moment so the new system has been drawn and measured,
// and so a burst of changes (system, link, its sig) redraws once.
const AUTO_DELAY_MS = 1200;
// The same pilot is often tracked by two copies of the map at once (the
// desktop app and a browser tab). Both see the jump and both would redraw,
// each from its own half-synced positions, and the server keeps whichever
// move lands last per system -- a mix of two layouts, systems on top of one
// another. So a browser waits longer than the desktop app (plus a little
// jitter for two browsers), and a copy that sees another one's redraw
// arrive while it waits stands down.
const BROWSER_EXTRA_MS = 2500;
const JITTER_MS = 800;
// A redraw moves many systems; a teammate dragging one doesn't count.
const REMOTE_REDRAW_MOVES = 2;
let autoTimer: ReturnType<typeof setTimeout> | null = null;
let remoteMoves = 0;

const autoOn = (m: { autoRedraw?: boolean; placementPattern?: string }) =>
  !!m.autoRedraw && m.placementPattern === 'flower';

/** Redraw after a jump that changed the chain, if this map has auto-redraw
 *  on (flower maps only), in the map's own direction. */
export function scheduleAutoRedraw(): void {
  if (!autoOn(useMapStore.getState().map)) return;
  if (autoTimer) clearTimeout(autoTimer);
  remoteMoves = 0;
  const delay = AUTO_DELAY_MS + (isDesktop() ? 0 : BROWSER_EXTRA_MS) + Math.random() * JITTER_MS;
  autoTimer = setTimeout(() => {
    autoTimer = null;
    if (remoteMoves >= REMOTE_REDRAW_MOVES) return;
    const { map } = useMapStore.getState();
    if (!autoOn(map)) return;
    redrawMap(map.placementDirection ?? 'east', false);
  }, delay);
}

/** Another client moved a system on this map. Enough of them while an auto
 *  redraw is pending means another copy is redrawing; let it. */
export function noteRemoteMove(): void {
  if (!autoTimer) return;
  remoteMoves++;
  if (remoteMoves >= REMOTE_REDRAW_MOVES) { clearTimeout(autoTimer); autoTimer = null; }
}
