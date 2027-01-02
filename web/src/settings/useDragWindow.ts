import { useCallback, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';

type Pos = { x: number; y: number };

// How much of the window must stay on screen, so it can't be lost off an edge.
const KEEP = 80;

const clampPos = (p: Pos, w: number): Pos => ({
  x: Math.min(Math.max(p.x, KEEP - w), window.innerWidth - KEEP),
  y: Math.min(Math.max(p.y, 0), window.innerHeight - KEEP),
});

function readPos(key: string): Pos | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Pos | null;
    return v && Number.isFinite(v.x) && Number.isFinite(v.y) ? v : null;
  } catch { return null; }
}

/**
 * A window moved by dragging its title bar. Until it is first moved it sits
 * where the page puts it (centred); after that, where it was left, kept
 * between visits under `key`. Presses on buttons, inputs and links in the bar
 * still work as normal.
 */
export function useDragWindow(key: string): {
  style: CSSProperties | undefined;
  onHeadPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
} {
  const [pos, setPos] = useState<Pos | null>(() => readPos(key));

  const onHeadPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a, [role="tab"]')) return;
    const win = (e.currentTarget as HTMLElement).closest<HTMLElement>('[role="dialog"]');
    if (!win) return;
    const rect = win.getBoundingClientRect();
    const dx = e.clientX - rect.left, dy = e.clientY - rect.top;
    let last: Pos = { x: rect.left, y: rect.top };
    const move = (ev: PointerEvent) => {
      last = clampPos({ x: ev.clientX - dx, y: ev.clientY - dy }, rect.width);
      setPos(last);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      try { localStorage.setItem(key, JSON.stringify(last)); } catch { /* private mode */ }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    e.preventDefault();
  }, [key]);

  // Re-clamped on each render, so a window left near an edge comes back into
  // view after the browser window is made smaller.
  const at = pos ? clampPos(pos, 320) : null;
  const style: CSSProperties | undefined = at ? { position: 'fixed', left: at.x, top: at.y, margin: 0 } : undefined;
  return { style, onHeadPointerDown };
}
