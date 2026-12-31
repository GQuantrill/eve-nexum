import type { PointerEvent as ReactPointerEvent } from 'react';
import { useMapStore } from '../store/mapStore';
import { clampSidebarWidth, MAP_SIDEBAR_DEFAULT, MAP_SIDEBAR_KEY } from '../utils/mapSidebarWidth';

/** The map sidebar's width, a drag handler for its left edge, and a reset
 *  (double-click the edge) back to the default. */
export function useMapSidebarWidth(): [number, (e: ReactPointerEvent<HTMLDivElement>) => void, () => void] {
  const width = useMapStore((s) => s.mapSidebarWidth);
  const setWidth = useMapStore((s) => s.setMapSidebarWidth);

  const start = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = width;
    let w = startW;
    const onMove = (ev: PointerEvent) => {
      // The sidebar is on the right: dragging left widens it.
      w = clampSidebarWidth(startW + (startX - ev.clientX), window.innerWidth);
      setWidth(w);
    };
    const onUp = () => {
      // Saved once, when the drag ends, not on every move.
      try { localStorage.setItem(MAP_SIDEBAR_KEY, String(w)); } catch { /* storage blocked */ }
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const reset = () => {
    setWidth(MAP_SIDEBAR_DEFAULT);
    try { localStorage.removeItem(MAP_SIDEBAR_KEY); } catch { /* storage blocked */ }
  };

  return [width, start, reset];
}
