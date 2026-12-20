import { useEffect } from 'react';
import { useStore } from '@xyflow/react';
import { useMapStore } from '../store/mapStore';
import { useUserSetting } from './useUserSetting';
import {
  ROUTE_LINKS_KEY, routeLinks, clearLinkRoutes, setDrawnLabelBoxes, pauseDrawnLabels, sidePoint, type RouteBox, type RouteLink, type Side,
} from '../utils/linkRouting';

/** How long the map has to sit still before links are routed again. */
const SETTLE_MS = 150;
const SIDES = new Set<string>(['top', 'right', 'bottom', 'left']);

type Handles = Array<{ id?: string | null; position: string }> | null | undefined;
/** The side a link's end leaves from, found the way React Flow finds it: the
 *  handle named, or with none named, the node's first handle (any kind for
 *  the target end, as the map connects loosely). */
function sideOf(list: Handles, handleId: string | null | undefined): Side | null {
  const h = !handleId ? list?.[0] : list?.find((x) => x.id === handleId);
  return h && SIDES.has(h.position) ? (h.position as Side) : null;
}

/**
 * Mounted once (in MapCanvas). With "Route links around systems" on, routes
 * every link around the systems whenever the layout settles: a drop, a
 * redraw, a corpmate's move, a link added. Not while anything is mid-drag.
 * With it off, the links' labels are still kept off each other.
 */
export function useLinkRouting(): void {
  const [on] = useUserSetting<boolean>(ROUTE_LINKS_KEY, false);
  const nodes = useStore((s) => s.nodes);
  const nodeLookup = useStore((s) => s.nodeLookup);
  const connections = useMapStore((s) => s.map.connections);
  // The locked sides as one string, so only a change to them routes again.
  const lockedSides = useMapStore((s) => s.map.systems
    .flatMap((sys) => (sys.lockedSides ?? []).map((side) => `${sys.id}:${side}`)).sort().join(','));

  useEffect(() => {
    if (!on) clearLinkRoutes();
    else setDrawnLabelBoxes(null);
    if (nodes.some((n) => n.dragging)) { pauseDrawnLabels(); return; }
    let cancelled = false;
    const timer = setTimeout(() => {
      const boxes: RouteBox[] = [];
      for (const n of nodeLookup.values()) {
        const w = n.measured?.width, h = n.measured?.height;
        if (!w || !h || n.hidden) continue;
        const p = n.internals.positionAbsolute;
        boxes.push({ id: n.id, x: p.x, y: p.y, w, h });
      }
      // Routing off: the links draw themselves, only their labels are placed.
      if (!on) { setDrawnLabelBoxes(boxes); return; }
      // A handle sitting under another system (overlapping systems) can't be
      // reached without crossing that system, so that end is routed from the
      // uncovered side nearest the other end instead.
      const byId = new Map(boxes.map((b) => [b.id, b]));
      const covered = (own: RouteBox, side: Side): boolean => {
        const p = sidePoint(own, side);
        return boxes.some((b) => b.id !== own.id && p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h);
      };
      const routeSide = (id: string, side: Side, otherId: string): Side | undefined => {
        const own = byId.get(id), other = byId.get(otherId);
        if (!own || !other || !covered(own, side)) return undefined;
        const ox = other.x + other.w / 2, oy = other.y + other.h / 2;
        const free = (['top', 'right', 'bottom', 'left'] as Side[]).filter((sd) => !covered(own, sd));
        free.sort((a, b) => {
          const pa = sidePoint(own, a), pb = sidePoint(own, b);
          return Math.hypot(pa.x - ox, pa.y - oy) - Math.hypot(pb.x - ox, pb.y - oy);
        });
        return free[0];
      };
      for (const a of boxes) {
        a.overlapping = boxes.some((b) => b.id !== a.id
          && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h);
      }
      const locks = new Set(lockedSides.split(','));
      const links: RouteLink[] = [];
      for (const c of connections) {
        const sb = nodeLookup.get(c.sourceId)?.internals.handleBounds;
        const tb = nodeLookup.get(c.targetId)?.internals.handleBounds;
        const sourceSide = sideOf(sb?.source, c.sourceHandle);
        const targetSide = sideOf([...(tb?.target ?? []), ...(tb?.source ?? [])], c.targetHandle);
        if (!sourceSide || !targetSide) continue;
        links.push({
          id: c.id, source: c.sourceId, target: c.targetId, sourceSide, targetSide,
          sourceRouteSide: routeSide(c.sourceId, sourceSide, c.targetId),
          targetRouteSide: routeSide(c.targetId, targetSide, c.sourceId),
          sourceHeld: !!c.sourceHandleLocked || locks.has(`${c.sourceId}:${sourceSide}`),
          targetHeld: !!c.targetHandleLocked || locks.has(`${c.targetId}:${targetSide}`),
        });
      }
      void routeLinks(boxes, links).catch((err) => {
        if (!cancelled) console.warn('[linkRouting] routing failed', err);
      });
    }, SETTLE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [on, nodes, nodeLookup, connections, lockedSides]);

  useEffect(() => () => { clearLinkRoutes(); setDrawnLabelBoxes(null); }, []);
}
