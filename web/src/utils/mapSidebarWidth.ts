// The right-hand map sidebar's width: dragged wider from its left edge, kept
// per device (screens differ). Never narrower than it always was, never more
// than 480 px or 45% of the window, so the map keeps the room.
export const MAP_SIDEBAR_KEY = 'nexum.mapSidebar.width';
export const MAP_SIDEBAR_DEFAULT = 250;
const MAX = 480;
const MAX_SHARE = 0.45;

export function clampSidebarWidth(w: number, viewport: number): number {
  const max = Math.max(MAP_SIDEBAR_DEFAULT, Math.min(MAX, Math.round(viewport * MAX_SHARE)));
  return Math.min(max, Math.max(MAP_SIDEBAR_DEFAULT, Math.round(w)));
}

export function loadMapSidebarWidth(): number {
  try {
    const n = parseInt(localStorage.getItem(MAP_SIDEBAR_KEY) ?? '', 10);
    return Number.isFinite(n) ? clampSidebarWidth(n, window.innerWidth) : MAP_SIDEBAR_DEFAULT;
  } catch { return MAP_SIDEBAR_DEFAULT; }
}
