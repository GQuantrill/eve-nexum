import { useState } from 'react';
import { Panel } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { useMapStore, getPlacementCell, type UndoCommand } from '../../store/mapStore';
import { useUserSetting } from '../../hooks/useUserSetting';
import {
  PLACEMENT_GAP, PLACEMENT_PATTERN_KEY, normalizePlacement, normalizePlacementPattern,
} from '../../hooks/useLocationTracking';
import { flowerLayout } from '../../utils/flowerLayout';

const GRID = 20;
const ceilToGrid = (n: number) => Math.ceil(n / GRID) * GRID;
const roundToGrid = (n: number) => Math.round(n / GRID) * GRID;

type Snapshot = { mapId: string; cmd: UndoCommand; prev: Map<string, { x: number; y: number }> };

/**
 * "Redraw map" and its undo, top right of the map while flower placement is
 * on. Flower placement only places each NEW system, so a chain built up over
 * a session still tangles; this lays the whole chain out as a tree in one go
 * (utils/flowerLayout.ts). Undo puts every system back where it was.
 */
export function FlowerRedraw({ canEdit, position }: { canEdit: boolean; position: 'top-right' | 'top-left' }) {
  const { t } = useTranslation();
  const [pattern] = useUserSetting<string>(PLACEMENT_PATTERN_KEY, 'clockwise');
  const [placement] = useUserSetting<string>('nexum.map.placement', 'east');
  const activeMapId = useMapStore((s) => s.activeMapId);
  const systemCount = useMapStore((s) => s.map.systems.length);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  // An undo belongs to the map it was made on.
  const undoable = snap && snap.mapId === activeMapId ? snap : null;

  if (!canEdit || normalizePlacementPattern(pattern) !== 'flower' || systemCount < 2) return null;

  const redraw = () => {
    const { map, activeMapId: mapId, moveSystem, pushUndo, optimizeConnections, snapToGrid } = useMapStore.getState();
    if (!mapId) return;
    const cell = getPlacementCell();
    const w = cell.w || 220;
    const h = cell.h || 120;
    const next = flowerLayout(map.systems, map.connections, {
      direction: normalizePlacement(placement),
      // Columns need room for the link labels between them; rows only a gap.
      stepX: ceilToGrid(w) + PLACEMENT_GAP,
      stepY: ceilToGrid(h) + GRID,
    });
    if (next.size === 0) return;
    const prev = new Map<string, { x: number; y: number }>();
    const commands: UndoCommand[] = [];
    for (const [id, p] of next) {
      const sys = map.systems.find((s) => s.id === id);
      if (!sys) continue;
      prev.set(id, sys.position);
      commands.push({ type: 'move_system', systemId: id, prevPosition: sys.position });
      moveSystem(id, snapToGrid ? { x: roundToGrid(p.x), y: roundToGrid(p.y) } : p, { skipUndo: true });
    }
    // One step for Ctrl+Z as well as the button.
    const cmd: UndoCommand = { type: 'batch', commands };
    pushUndo(cmd);
    optimizeConnections();
    setSnap({ mapId, cmd, prev });
  };

  const undo = async () => {
    const s = undoable;
    if (!s) return;
    setSnap(null);
    const store = useMapStore.getState();
    if (store.activeMapId !== s.mapId) return;
    const top = store.undoStack[store.undoStack.length - 1];
    if (top === s.cmd) {
      await store.undo();
    } else {
      // Something else was done since: put just these systems back.
      for (const [id, p] of s.prev) store.moveSystem(id, p, { skipUndo: true });
    }
    useMapStore.getState().optimizeConnections();
  };

  return (
    <Panel position={position} className="flower-redraw">
      <button type="button" className="btn btn--sm" onClick={redraw} data-tooltip={t('mapControls.redrawTooltip')}>
        {t('mapControls.redraw')}
      </button>
      {undoable && (
        <button type="button" className="btn btn--sm" onClick={() => { void undo(); }}>
          {t('mapControls.redrawUndo')}
        </button>
      )}
    </Panel>
  );
}
