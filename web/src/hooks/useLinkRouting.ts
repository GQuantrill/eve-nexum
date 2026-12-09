import { useEffect } from 'react';
import { useStore } from '@xyflow/react';
import { useMapStore } from '../store/mapStore';
import { useUserSetting } from './useUserSetting';
import {
  ROUTE_LINKS_KEY, routeLinks, clearLinkRoutes, type RouteBox, type RouteLink, type Side,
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
 */
export function useLinkRouting(): void {
  const [on] = useUserSetting<boolean>(ROUTE_LINKS_KEY, false);
  const nodes = useStore((s) => s.nodes);
  const nodeLookup = useStore((s) => s.nodeLookup);
  const connections = useMapStore((s) => s.map.connections);

  useEffect(() => {
    if (!on) { clearLinkRoutes(); return; }
    if (nodes.some((n) => n.dragging)) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const boxes: RouteBox[] = [];
      for (const n of nodeLookup.values()) {
        const w = n.measured?.width, h = n.measured?.height;
        if (!w || !h || n.hidden) continue;
        const p = n.internals.positionAbsolute;
        boxes.push({ id: n.id, x: p.x, y: p.y, w, h });
      }
      const links: RouteLink[] = [];
      for (const c of connections) {
        const sb = nodeLookup.get(c.sourceId)?.internals.handleBounds;
        const tb = nodeLookup.get(c.targetId)?.internals.handleBounds;
        const sourceSide = sideOf(sb?.source, c.sourceHandle);
        const targetSide = sideOf([...(tb?.target ?? []), ...(tb?.source ?? [])], c.targetHandle);
        if (sourceSide && targetSide) links.push({ id: c.id, source: c.sourceId, target: c.targetId, sourceSide, targetSide });
      }
      void routeLinks(boxes, links).catch((err) => {
        if (!cancelled) console.warn('[linkRouting] routing failed', err);
      });
    }, SETTLE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [on, nodes, nodeLookup, connections]);

  useEffect(() => () => clearLinkRoutes(), []);
}
