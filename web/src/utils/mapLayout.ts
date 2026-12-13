// Saving the active map's layout settings (placement pattern, direction,
// auto-redraw): optimistic in the store, put back if the server refuses.
import { useMapStore } from '../store/mapStore';
import { api } from '../api/client';
import { toast } from './toastStore';
import i18n from '../i18n';
import type { WormholeMap } from '../types';

export type MapLayoutPatch = Partial<Pick<WormholeMap, 'placementPattern' | 'placementDirection' | 'autoRedraw'>>;

/** True once saved. */
export async function saveMapLayout(patch: MapLayoutPatch): Promise<boolean> {
  const { activeMapId: mapId, map } = useMapStore.getState();
  if (!mapId) return false;
  // Auto-redraw only means anything on a flower map.
  const full: MapLayoutPatch = { ...patch };
  if (patch.placementPattern !== undefined && patch.placementPattern !== 'flower' && map.autoRedraw) full.autoRedraw = false;
  const before: MapLayoutPatch = {
    placementPattern: map.placementPattern ?? '', placementDirection: map.placementDirection ?? 'east',
    autoRedraw: !!map.autoRedraw,
  };
  useMapStore.setState((s) => ({ map: { ...s.map, ...full } }));
  try {
    await api(`/api/maps/${mapId}`, { method: 'PATCH', body: JSON.stringify(full) });
    return true;
  } catch {
    useMapStore.setState((s) => (s.activeMapId === mapId ? { map: { ...s.map, ...before } } : {}));
    toast.error(i18n.t('mapControls.layoutSaveFailed'));
    return false;
  }
}
