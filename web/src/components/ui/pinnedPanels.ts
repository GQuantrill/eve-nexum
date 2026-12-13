import { useSyncExternalStore } from 'react';
import { useMapStore } from '../../store/mapStore';
import { useUserSetting } from '../../hooks/useUserSetting';
import type { PanelGeometry } from './FloatingPanel';

// Pinned floating panes. An undocked system pane (Notes, Signatures...) lives
// inside the system panel, which only exists while a system is selected, so
// it used to vanish whenever the selection cleared (a connection clicked, the
// panel closed). A pinned one stays up showing the last system clicked on
// this map, and still follows the selection as before.

export const FLOATING_KEY = 'nexum.floatingPanels';
export const PINNED_KEY   = 'nexum.floatingPanels.pinned';

// The last system selected, per map, so a pinned pane knows what to show once
// nothing is. Tracked from the store rather than set in each place that
// selects, so every way of selecting counts.
let last: { mapId: string | null; id: string } | null = null;
const subs = new Set<() => void>();
useMapStore.subscribe((s) => {
  const next = s.selectedSystemId
    ? { mapId: s.activeMapId, id: s.selectedSystemId }
    : last && last.mapId !== s.activeMapId ? null : last;
  if (next?.id === last?.id && next?.mapId === last?.mapId) return;
  last = next;
  subs.forEach((f) => f());
});

/** The id of the last system selected on the open map, if it's still there. */
export function useLastSystemId(): string | null {
  const l = useSyncExternalStore(
    (cb) => { subs.add(cb); return () => { subs.delete(cb); }; },
    () => last,
    () => last,
  );
  const exists = useMapStore((s) => !!l && s.activeMapId === l.mapId && s.map.systems.some((x) => x.id === l.id));
  return exists ? l!.id : null;
}

/** Pinned pane ids that are also floating (a redocked pane isn't pinned). */
export function usePinnedPanels(): [string[], (id: string) => void] {
  const [floating] = useUserSetting<Record<string, PanelGeometry>>(FLOATING_KEY, {});
  const [pinnedRaw, setPinned] = useUserSetting<string[]>(PINNED_KEY, []);
  const pinned = (Array.isArray(pinnedRaw) ? pinnedRaw : []).filter((id) => floating && floating[id]);
  const toggle = (id: string) => setPinned((prev) => {
    const list = Array.isArray(prev) ? prev : [];
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  });
  return [pinned, toggle];
}
