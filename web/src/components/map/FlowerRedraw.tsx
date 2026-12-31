import { useState } from 'react';
import { Panel } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../store/mapStore';
import { useUserSetting } from '../../hooks/useUserSetting';
import { PLACEMENT_PATTERN_KEY, normalizePlacement, normalizePlacementPattern } from '../../hooks/useLocationTracking';
import { redrawMap, type Redrawn } from '../../utils/redrawMap';
import { saveMapLayout } from '../../utils/mapLayout';

/**
 * "Redraw map", its undo, and "Auto-redraw", top of the map whenever new
 * systems here are placed the flower way -- the map's own layout, or the
 * pilot's when the map leaves it to them. Flower placement only places each
 * NEW system, so a chain built up over a session still tangles; Redraw lays
 * the whole chain out as a tree in one go (utils/flowerLayout.ts).
 *
 * Auto-redraw belongs to a flower MAP: after each jump the jumping pilot's
 * client redraws it in the map's direction, so pilots with different
 * settings don't flip the chain back and forth. Turning it on from here
 * makes the map flower in this pilot's direction, if it wasn't already.
 */
export function FlowerRedraw({ canEdit, position }: { canEdit: boolean; position: 'top-right' | 'top-left' }) {
  const sidebarOpen = useMapStore((s) => s.mapOptionsOpen);
  const sidebarWidth = useMapStore((s) => s.mapSidebarWidth);

  const { t } = useTranslation();
  const [myPattern] = useUserSetting<string>(PLACEMENT_PATTERN_KEY, 'clockwise');
  const [myPlacement] = useUserSetting<string>('nexum.map.placement', 'east');
  const activeMapId = useMapStore((s) => s.activeMapId);
  const systemCount = useMapStore((s) => s.map.systems.length);
  const mapPattern = useMapStore((s) => s.map.placementPattern ?? '');
  const mapDirection = useMapStore((s) => s.map.placementDirection ?? 'east');
  const autoRedraw = useMapStore((s) => !!s.map.autoRedraw && s.map.placementPattern === 'flower');
  const [snap, setSnap] = useState<Redrawn | null>(null);
  // An undo belongs to the map it was made on.
  const undoable = snap && snap.mapId === activeMapId ? snap : null;

  const pattern = mapPattern || normalizePlacementPattern(myPattern);
  if (!canEdit || pattern !== 'flower') return null;
  const direction = mapPattern ? mapDirection : normalizePlacement(myPlacement);

  const redraw = (dir = direction) => {
    const r = redrawMap(dir);
    if (r) setSnap(r);
  };

  const undo = async () => {
    const s = undoable;
    if (!s) return;
    setSnap(null);
    const store = useMapStore.getState();
    if (store.activeMapId !== s.mapId) return;
    if (store.undoStack[store.undoStack.length - 1] === s.cmd) {
      await store.undo();
    } else {
      // Something else was done since: put just these systems back.
      for (const [id, p] of s.prev) store.moveSystem(id, p, { skipUndo: true });
      useMapStore.getState().optimizeConnections();
    }
  };

  const toggleAuto = () => {
    if (autoRedraw) { void saveMapLayout({ autoRedraw: false }); return; }
    // On: the map becomes flower (in this pilot's direction, unless it
    // already has its own), so everyone's jumps redraw it the same way.
    const patch = mapPattern === 'flower'
      ? { autoRedraw: true }
      : { autoRedraw: true, placementPattern: 'flower' as const, placementDirection: direction };
    void saveMapLayout(patch).then((ok) => { if (ok) redraw(patch.placementDirection ?? mapDirection); });
  };

  return (
    <Panel position={position} className="flower-redraw"
      // In a right-hand corner, keep clear of the map sidebar while it's open.
      style={position.endsWith('right') ? { marginRight: sidebarOpen ? sidebarWidth - 22 + 15 : 15, transition: 'margin-right 0.2s ease' } : undefined}>
      {systemCount >= 2 && (
        <button type="button" className="btn btn--sm" onClick={() => redraw()} data-tooltip={t(mapPattern ? 'mapControls.redrawTooltipMap' : 'mapControls.redrawTooltipOwn',
            { direction: t(`mapControls.dir_${direction}`) })}>
          {t('mapControls.redraw')}
        </button>
      )}
      {undoable && (
        <button type="button" className="btn btn--sm" onClick={() => { void undo(); }}>
          {t('mapControls.redrawUndo')}
        </button>
      )}
      <button
        type="button"
        className={`btn btn--sm${autoRedraw ? ' flower-redraw__on' : ''}`}
        aria-pressed={autoRedraw}
        onClick={toggleAuto}
        data-tooltip={t('mapControls.autoRedrawTooltip', { direction: t(`mapControls.dir_${direction}`) })}
      >
        {t(autoRedraw ? 'mapControls.autoRedrawOn' : 'mapControls.autoRedrawOff')}
      </button>
    </Panel>
  );
}
