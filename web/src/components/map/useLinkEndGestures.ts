// Shift gestures on a system's side dots (utils/linkLocks.ts):
//   Shift + drag from a side to another side of the same system moves its
//   links there;
//   Shift + click on a side, with a link selected, moves that link's end
//   there;
//   Shift + double-click on a side locks or unlocks that side -- or, with a
//   link selected whose end is on that side, just that link's end.
// Caught in the capture phase on the WINDOW, so React Flow never starts a new
// link, a node drag or -- Shift being its selection key -- a selection box
// from the same press. Not on the map wrapper: React handles events at the
// app root, above the wrapper, so React Flow's pane would take the press
// (onPointerDownCapture) and stop it before a wrapper listener ran.
import { useEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { toggleSideLock, toggleSelectedEndLock, moveLinkEnd, moveSelectedLinkTo } from '../../utils/linkLocks';
import { toast } from '../../utils/toastStore';
import type { Side } from './edgeUtils';

const SIDE_SET = new Set<string>(['top', 'right', 'bottom', 'left']);

export interface LinkEndDrag { x1: number; y1: number; x2: number; y2: number }

/** How far (screen px) from a side dot a Shift press still counts as on it --
 *  the dots are small, and a near miss would otherwise drag the system. */
const NEAR_DOT = 16;

/** A Shift + click waits this long (ms) to see if it's the first half of a
 *  Shift + double-click (lock), so locking doesn't also move a link. */
const CLICK_WAIT = 260;

/** The side dot pressed: the one under the pointer, else the nearest within
 *  NEAR_DOT. The search covers every dot on the map, not just the element
 *  hit -- a hovered system's links are raised above it, so a press on a dot
 *  where links attach lands on a link, not the dot. */
function handleOf(t: EventTarget | null, x?: number, y?: number, root?: Element): { el: HTMLElement; nodeId: string; side: Side } | null {
  let el = (t as Element | null)?.closest?.('.react-flow__handle.system-handle') as HTMLElement | null;
  if (!el && root && x !== undefined && y !== undefined) {
    let best = NEAR_DOT;
    root.querySelectorAll<HTMLElement>('.react-flow__handle.system-handle').forEach((h) => {
      const r = h.getBoundingClientRect();
      const d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2));
      if (d <= best) { best = d; el = h; }
    });
  }
  const nodeId = el?.dataset.nodeid;
  const side = el?.dataset.handleid;
  if (!el || !nodeId || !side || !SIDE_SET.has(side)) return null;
  return { el, nodeId, side: side as Side };
}

/** The side of `nodeEl` nearest the pointer, if the pointer is on or just
 *  around it -- so a drop needn't land exactly on the small dot. */
function sideNear(nodeEl: Element, x: number, y: number): Side | null {
  const r = nodeEl.getBoundingClientRect();
  const PAD = 24;
  if (x < r.left - PAD || x > r.right + PAD || y < r.top - PAD || y > r.bottom + PAD) return null;
  const d: [Side, number][] = [
    ['top', Math.abs(y - r.top)], ['bottom', Math.abs(y - r.bottom)],
    ['left', Math.abs(x - r.left)], ['right', Math.abs(x - r.right)],
  ];
  return d.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
}

export function useLinkEndGestures(ref: RefObject<HTMLDivElement | null>, enabled: boolean): LinkEndDrag | null {
  const { t } = useTranslation();
  const [drag, setDrag] = useState<LinkEndDrag | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;

    let shift = false;
    const setShift = (on: boolean) => {
      if (on === shift) return;
      shift = on;
      el.classList.toggle('map-shift', on);
    };
    const onKey = (e: KeyboardEvent) => setShift(e.shiftKey);
    const onBlur = () => setShift(false);
    const onHover = (e: MouseEvent) => setShift(e.shiftKey);

    let active: { nodeId: string; side: Side; x1: number; y1: number } | null = null;
    let cleanupDrag: (() => void) | null = null;
    let clickTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelClick = () => { if (clickTimer) clearTimeout(clickTimer); clickTimer = null; };

    // Shift + click on a dot: move the selected link's end there.
    const clickDot = (nodeId: string, side: Side) => {
      const r = moveSelectedLinkTo(nodeId, side);
      if (r === 'none') toast.info(t('linkLocks.selectLinkFirst'));
      else if (r === 'locked') toast.info(t('linkLocks.linkEndLocked'));
    };

    const swallow = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
    const inMap = (e: Event) => e.target instanceof Node && el.contains(e.target);

    const onDown = (e: PointerEvent | MouseEvent) => {
      if (!e.shiftKey || e.button !== 0 || !inMap(e)) return;
      const h = handleOf(e.target, e.clientX, e.clientY, el);
      if (!h) return;
      swallow(e);
      if (e.type !== 'pointerdown' || active) return;
      const r = h.el.getBoundingClientRect();
      active = { nodeId: h.nodeId, side: h.side, x1: r.left + r.width / 2, y1: r.top + r.height / 2 };
      const start = active;
      const move = (ev: PointerEvent) => {
        setDrag({ x1: start.x1, y1: start.y1, x2: ev.clientX, y2: ev.clientY });
      };
      const up = (ev: PointerEvent) => {
        cleanupDrag?.();
        if (Math.hypot(ev.clientX - start.x1, ev.clientY - start.y1) < 6) {
          cancelClick();
          clickTimer = setTimeout(() => { clickTimer = null; clickDot(start.nodeId, start.side); }, CLICK_WAIT);
          return;
        }
        const nodeEl = el.querySelector(`.react-flow__node[data-id="${CSS.escape(start.nodeId)}"]`);
        const hit = handleOf(document.elementFromPoint(ev.clientX, ev.clientY), ev.clientX, ev.clientY, el);
        const to = hit && hit.nodeId === start.nodeId ? hit.side : nodeEl ? sideNear(nodeEl, ev.clientX, ev.clientY) : null;
        if (to && to !== start.side) {
          const moved = moveLinkEnd(start.nodeId, start.side, to);
          if (moved === 'locked') toast.info(t('linkLocks.sideIsLocked'));
          else if (!moved) toast.info(t('linkLocks.nothingToMove'));
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      cleanupDrag = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        active = null;
        cleanupDrag = null;
        setDrag(null);
      };
    };

    const onClick = (e: MouseEvent) => {
      if (e.shiftKey && inMap(e) && handleOf(e.target, e.clientX, e.clientY, el)) swallow(e);
    };

    const onDblClick = (e: MouseEvent) => {
      if (!e.shiftKey || !inMap(e)) return;
      const h = handleOf(e.target, e.clientX, e.clientY, el);
      if (!h) return;
      swallow(e);
      cancelClick();
      const end = toggleSelectedEndLock(h.nodeId, h.side);
      if (end !== null) toast.info(t(end ? 'linkLocks.endLocked' : 'linkLocks.endUnlocked'));
      else toast.info(t(toggleSideLock(h.nodeId, h.side) ? 'linkLocks.sideLocked' : 'linkLocks.sideUnlocked'));
    };

    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', onBlur);
    el.addEventListener('mousemove', onHover);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('dblclick', onDblClick, true);
    return () => {
      cleanupDrag?.();
      cancelClick();
      el.classList.remove('map-shift');
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', onBlur);
      el.removeEventListener('mousemove', onHover);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('dblclick', onDblClick, true);
    };
  }, [ref, enabled, t]);

  return drag;
}
