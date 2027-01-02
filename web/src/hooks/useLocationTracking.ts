import { useEffect, useRef } from 'react';
import { useMapStore, getPlacementCell, registerPlacementFix } from '../store/mapStore';
import { useCharacterLocation, useCharacterLocationCheckedAt, useCharacterLocationOwner } from './useCharacterLocation';
import { useCanTrackJumps } from './useCanEdit';
import { useAuth } from '../context/AuthContext';
import { readUserSetting } from './useUserSetting';
import { routeHandles } from '../components/map/edgeUtils';
import { maybeConfirmWhJump } from './whJumpConfirm';
import { prefetchStargateNeighbors, isDefiniteWormholeHop } from '../utils/stargateAdjacency';
import { recordConnectionJump } from '../utils/recordConnectionJump';
import { noteActivity } from './useIdleLock';
import { requestChainNumber } from '../utils/chainNumber';
import { arrivalClass } from '../utils/whDest';
import { scheduleAutoRedraw } from '../utils/redrawMap';
import {
  effectivePlacement, flowerDirection, readPlaceByStars, type PlacementDirection, type PlacementPattern,
} from '../utils/placement';
export {
  normalizePlacement, normalizePlacementPattern, readPlacementPattern, effectivePlacement,
  readPlaceByStars, PLACEMENT_PATTERN_KEY, PLACE_BY_STARS_KEY, type PlacementDirection, type PlacementPattern,
} from '../utils/placement';
import { rememberStar, starOf, starBearing, type StarPos } from '../utils/starPositions';
import type { SystemClass, WormholeEffect } from '../types';

interface Box { position: { x: number; y: number } }

// AABB overlap test between two top-left-anchored w×h boxes, padded by `gap`.
function boxesOverlap(ax: number, ay: number, bx: number, by: number, w: number, h: number, gap: number): boolean {
  return ax < bx + w + gap && ax + w + gap > bx && ay < by + h + gap && ay + h + gap > by;
}

// The two real capsule hulls — the Genolution variant is the same pod with a
// different type id. (The server's kill feed classifies pod kills off the same
// pair; the SDE's other "Capsule ..." rows are SKINs, not hulls.)
const CAPSULE_TYPE_IDS = new Set([670, 33328]);

/**
 * Did the pilot wake up in a pod rather than fly here?
 *
 * Getting podded always ends the same way: a BRAND NEW capsule at your medical
 * clone, which is routinely a trade hub on the far side of the cluster. Both
 * halves are needed — a new hull alone is a ship swap, and being in a pod alone
 * is just someone flying a pod, which is a perfectly normal thing to do through
 * a wormhole.
 *
 * Exported for the tests: the rule is small but the cost of getting it wrong is
 * a map that lies about its topology.
 */
export function arrivedInPod(hullChanged: boolean, shipTypeId: number | null | undefined): boolean {
  return hullChanged && shipTypeId != null && CAPSULE_TYPE_IDS.has(shipTypeId);
}

/**
 * True when a system change was a CLONE JUMP rather than a hop someone flew.
 *
 * A clone jump needs a capsule and a station or structure at both ends: you
 * jump from docked to docked. A wormhole cannot be flown docked — you have to
 * undock, warp to the hole and jump it — so a system change seen docked at
 * both ends was not flown, whatever else it was.
 *
 * This replaces a check that could never fire. The old one was
 * `hullChanged && destination is one of my clone systems`, and a clone jump is
 * capsule to capsule, so the hull does not change and the whole expression was
 * always false. Granting the ESI clones scope would not have helped: the dead
 * half was the hull, not the clone list. The pod-death rule above is in the
 * same position for clone jumps — it also requires a hull change — which is
 * why it only ever caught deaths, where you were flying a ship beforehand.
 *
 * Needs no scope at all: station_id / structure_id come back from the location
 * endpoint we already read.
 *
 * The cost is a real connection lost if someone undocks, crosses to a hole,
 * jumps it and docks on the far side inside one 10s poll, which is not a
 * manoeuvre that fits in ten seconds. The trade is the one this file makes
 * throughout: a missing connection a scout re-adds beats a false one that
 * makes the map lie about topology.
 */
export function cloneJumpedBetween(dockedBefore: boolean, dockedNow: boolean): boolean {
  return dockedBefore && dockedNow;
}

/**
 * The pod-death check for a pilot whose ship nexum can't see (they didn't allow
 * the Ship scope, so arrivedInPod above has no hull to compare).
 *
 * A pod death always ends DOCKED at your medical clone. Going from in space to
 * docked in another system between two readings can't be flown: you would have
 * to jump, warp to a station or citadel and dock inside one poll. So treat it
 * like a clone jump: record the system, draw no connection.
 *
 * Only used when the ship is unknown, so a pilot who allows Ship keeps exactly
 * the old behaviour. Blind spot (shared with the hull check when you board a
 * new ship first): respawning and undocking before the next reading. Its own
 * false alarm, jumping then docking inside one poll, loses a link, never
 * invents one.
 */
export function respawnedDocked(shipKnown: boolean, dockedBefore: boolean, dockedNow: boolean): boolean {
  return !shipKnown && !dockedBefore && dockedNow;
}

// Snap-grid size — must match MapCanvas's snapGrid ([20,20]) and mapStore's GRID.
const GRID = 20;
// Auto-placed systems always sit a consistent 4 grid squares clear of the
// system they're placed next to — rather than a node-width-dependent gap that
// drifted as the uniform-size max grew.
export const PLACEMENT_GAP = 4 * GRID;
const ceilToGrid  = (n: number) => Math.ceil(n / GRID) * GRID;
const roundToGrid = (n: number) => Math.round(n / GRID) * GRID;

// Slots around the source, both clockwise (+y is down): cardinals first, then
// diagonals, scaled by `ring` for distance. The user's default-placement pref
// picks the starting cardinal direction; rotation continues clockwise from
// there. Legacy 'horizontal'/'vertical' settings map to east/south.
// (PlacementDirection, normalizePlacement & co. live in utils/placement.ts.)

// Slot rings keyed by the preferred start: that cardinal first, then clockwise
// through the rest, diagonals last.
const OFFSETS_BY_DIR: Record<PlacementDirection, [number, number][]> = {
  east:  [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]],
  south: [[0, 1], [-1, 0], [0, -1], [1, 0], [-1, 1], [-1, -1], [1, -1], [1, 1]],
  west:  [[-1, 0], [0, -1], [1, 0], [0, 1], [-1, -1], [1, -1], [1, 1], [-1, 1]],
  north: [[0, -1], [1, 0], [0, 1], [-1, 0], [1, -1], [1, 1], [-1, 1], [-1, -1]],
};
// How the slots are tried. 'clockwise' rings round the source (above).
// 'flower' (experimental) fans out into the next column in the preferred
// direction: level with the source first, then one row to one side (above,
// for east), one to the other, two each way and so on, so a system's
// branches line up in a column like a tree.
// The pattern setting and effectivePlacement: utils/placement.ts.

const FLOWER_COLUMNS = 3;  // columns out from the source before giving up
const FLOWER_SPREAD  = 8;  // rows each side of level within a column

/** Flower slots in step units: column k out in `direction`, then level,
 *  side A, side B, alternating outwards. Side A is a quarter turn
 *  anticlockwise from the direction (east -> above, south -> right). */
export function flowerOffsets(direction: PlacementDirection): [number, number][] {
  const [fx, fy] = FALLBACK_BY_DIR[direction];
  const [ax, ay] = [fy, -fx];
  const out: [number, number][] = [];
  for (let k = 1; k <= FLOWER_COLUMNS; k++) {
    out.push([fx * k, fy * k]);
    for (let j = 1; j <= FLOWER_SPREAD; j++) {
      out.push([fx * k + ax * j, fy * k + ay * j]);
      out.push([fx * k - ax * j, fy * k - ay * j]);
    }
  }
  return out;
}

/** Slots round the source (in steps), best first for `bearing`: each ring of
 *  slots out to BEARING_RINGS, scored by how far out it is plus how far off
 *  the bearing it points, so a slot a little off the bearing beats one twice
 *  as far out, but a slot on the wrong side never beats one further out on
 *  the right side. */
const BEARING_RINGS = 4;
const OFF_BEARING_COST = 2.5; // rings per half-turn off the bearing
export function bearingOffsets(bearing: number): [number, number][] {
  const out: { o: [number, number]; score: number }[] = [];
  for (let r = 1; r <= BEARING_RINGS; r++) {
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      let off = Math.abs(Math.atan2(dy, dx) - bearing) % (2 * Math.PI);
      if (off > Math.PI) off = 2 * Math.PI - off;
      // Only the half facing the bearing: the other side is the usual rule's.
      if (off > Math.PI / 2) continue;
      out.push({ o: [dx, dy], score: r + (OFF_BEARING_COST * off) / Math.PI });
    }
  }
  return out.sort((a, b) => a.score - b.score).map((s) => s.o);
}

// Dense-map fallback: a single step in the preferred direction.
const FALLBACK_BY_DIR: Record<PlacementDirection, [number, number]> = {
  east: [1, 0], south: [0, 1], west: [-1, 0], north: [0, -1],
};

// Pick a position for a newly auto-added system by rotating clockwise around
// the system it was jumped from, starting in the preferred direction (right of
// the source when horizontal, below it when vertical), then the rest of the
// ring, then outward on wider rings. Each candidate is collision-checked
// against every node, so it also dodges unrelated systems sitting in a slot.
export function findFreePosition(
  source: { x: number; y: number },
  systems: Box[],
  w: number,
  h: number,
  gap: number,
  direction: PlacementDirection,
  snap: boolean,
  pattern: PlacementPattern = 'clockwise',
  /** Screen angle (0 east, PI/2 south) the new system really lies in: a
   *  wormhole's K-space exit goes on that side of it, nearest slot first. */
  bearing: number | null = null,
): { x: number; y: number } {
  // When snap-to-grid is on and the source isn't grid-aligned, `place()` rounds
  // each candidate up to GRID/2 toward its neighbours. The up/left cardinal
  // slots sit at an exact box boundary, so that rounding tips them into a false
  // collision and the ring silently skips those directions — nothing ever lands
  // above/left of the source. Relax the collision margin by that rounding
  // tolerance so every slot stays reachable; the step spacing is unchanged.
  const collideGap = snap ? Math.max(0, gap - GRID / 2) : gap;
  const collides = (x: number, y: number) =>
    systems.some((s) => boxesOverlap(x, y, s.position.x, s.position.y, w, h, collideGap));

  // Grid-aligned step: a whole node footprint rounded up to the grid plus the
  // fixed gap, so spacing is consistent instead of drifting with node width.
  // When snap-to-grid is on, the final position is rounded onto the grid too.
  const place = (x: number, y: number) =>
    snap ? { x: roundToGrid(x), y: roundToGrid(y) } : { x, y };
  const stepX = ceilToGrid(w) + gap;
  const stepY = ceilToGrid(h) + gap;
  if (bearing != null && Number.isFinite(bearing)) {
    for (const [dx, dy] of bearingOffsets(bearing)) {
      const c = place(source.x + dx * stepX, source.y + dy * stepY);
      if (!collides(c.x, c.y)) return c;
    }
  }
  if (pattern === 'flower') {
    for (const [dx, dy] of flowerOffsets(direction)) {
      const c = place(source.x + dx * stepX, source.y + dy * stepY);
      if (!collides(c.x, c.y)) return c;
    }
  }
  const offsets = OFFSETS_BY_DIR[direction];
  for (let ring = 1; ring <= 6; ring++) {
    for (const [dx, dy] of offsets) {
      const c = place(source.x + dx * ring * stepX, source.y + dy * ring * stepY);
      if (!collides(c.x, c.y)) return c;
    }
  }
  // Dense map — fall back to a single step in the preferred direction.
  const [fx, fy] = FALLBACK_BY_DIR[direction];
  return place(source.x + fx * stepX, source.y + fy * stepY);
}

export interface JumpSystem {
  eveSystemId: number;
  name:        string;
  systemClass: string;
  effect:      string;
  statics:     string[];
  regionName:  string | null;
  npcType:     string | null;
  /** Which way across New Eden a K-space system lies (server, from the star
   *  map); null for anything else. */
  bearing?:    number | null;
  /** Its spot on the star map (K-space only), to place the next system from. */
  star?:       StarPos | null;
}

/** Classes that are K-space for placement: an exit to one from anywhere else
 *  goes on the side it really lies. */
const KSPACE_PLACE = new Set(['HS', 'LS', 'NS']);
/** The bearing to place a new system by: only out of a wormhole system (not
 *  between K-space systems, which keep the usual rule). */
export function exitBearing(sourceClass: string | null | undefined, bearing: number | null | undefined): number | null {
  if (bearing == null || !sourceClass || KSPACE_PLACE.has(sourceClass) || sourceClass === 'Pochven') return null;
  return bearing;
}

/** Which side of `from` a new system goes on: out of a wormhole, the way the
 *  K-space system lies across New Eden (exitBearing); from one K-space system
 *  to another, the way it lies from that one on the star map, so a gate trail
 *  comes out in its real shape. Null (the usual rule) otherwise, or when the
 *  star map spot of either isn't known. */
export function placementBearing(
  from: { systemClass?: string | null; eveSystemId?: number | null },
  to: { bearing?: number | null; star?: StarPos | null },
): number | null {
  if (!readPlaceByStars()) return null;
  if (from.systemClass && KSPACE_PLACE.has(from.systemClass)) {
    return to.bearing == null ? null : starBearing(starOf(from.eveSystemId), to.star);
  }
  return exitBearing(from.systemClass, to.bearing);
}

// K-space classes suppressed by the opt-in "don't track K-space" setting.
// Pochven is deliberately NOT here — it's wormhole-relevant, so it's always
// tracked like J-space.
const KSPACE_SKIP = new Set(['HS', 'LS', 'NS']);
const isKspaceSkip = (cls: string) => KSPACE_SKIP.has(cls);

/**
 * Apply one "the player is now in `system`, arriving from `prevMapSystemId`"
 * jump to the active map: reuse the system if it's already placed, otherwise
 * auto-add it at the next free slot around the source (same clockwise
 * findFreePosition logic live tracking uses), then add or un-break the
 * connection. Returns the resulting map-system id, or null when the system
 * isn't on the map and `canAdd` is false (locked / no edit / tracking off).
 *
 * Shared by the live tracker below and `nexumDebug.simulateJumps`, so the
 * console debug tool drives the exact same placement code as a real jump.
 */
/** Fired when a jump traversed a mapped connection — carries the connection and
 *  its endpoints so a caller can log the crossing (jump log). Never affects
 *  placement or mass. */
export type OnConnectionJump = (info: { connId: string; fromMapSystemId: string; toMapSystemId: string }) => void;

// A jump is only trusted when the two readings that bracket it are close
// together. This sits well clear of one minute on purpose: a hidden tab -- which
// is where the mapper usually is, behind the game client -- gets its timers
// clamped by the browser to roughly one tick per minute, so a threshold near 60s
// would start discarding perfectly real connections during ordinary background
// use. Three minutes is long enough that normal throttling never trips it, and
// short enough to catch the case this guards: a pilot crossing several systems
// while tracking was stalled.
const MAX_TRACKING_GAP_MS = 180_000;

export function applyJump(
  system: JumpSystem,
  prevMapSystemId: string | null,
  canAdd: boolean,
  onJump?: OnConnectionJump,
  /** True when the pilot got here by clone jump rather than by flying — the
   *  system is still recorded, but no connection is drawn to it. */
  teleported = false,
): string | null {
  const { map, addSystem, addConnection, updateConnection, updateSystem, snapToGrid } = useMapStore.getState();

  let mapSystemId: string;
  let chainChanged = false;
  // Match by eve id; also match an UNRESOLVED (null eve id) node by name — e.g. a
  // demo-map or manually-typed node that never resolved its system id — so the
  // jump upgrades it in place instead of dropping a duplicate. "Unknown"
  // placeholders never collide (their name isn't a real system name).
  const existing = map.systems.find((s) =>
    (s.eveSystemId != null && s.eveSystemId === system.eveSystemId) ||
    (s.eveSystemId == null && s.name.toLowerCase() === system.name.toLowerCase()),
  );
  if (existing) {
    mapSystemId = existing.id;
    // Fill an unresolved node in with the real system's details.
    if (existing.eveSystemId == null && system.eveSystemId != null) {
      updateSystem(existing.id, {
        eveSystemId: system.eveSystemId,
        systemClass: system.systemClass as SystemClass,
        effect:      system.effect as WormholeEffect,
        statics:     system.statics,
        regionName:  system.regionName,
        npcType:     system.npcType,
      });
    }
  } else {
    if (!canAdd) return null;
    // Placement cell = the largest full node footprint (height included), so
    // every cell fits any node and tiles with consistent 3-square gutters
    // regardless of the uniform-size toggle. Falls back to a nominal node size
    // before any node has been measured.
    const cell = getPlacementCell();
    const w = cell.w || 220;
    const h = cell.h || 120;
    const gap = PLACEMENT_GAP;
    let source: { x: number; y: number };
    let bearing: number | null = null;
    if (prevMapSystemId && map.systems.some((s) => s.id === prevMapSystemId)) {
      const from = map.systems.find((s) => s.id === prevMapSystemId)!;
      source = from.position;
      bearing = placementBearing(from, system);
    } else {
      source = {
        x: map.systems.length ? map.systems.reduce((sum, s) => sum + s.position.x, 0) / map.systems.length : 0,
        y: map.systems.length ? map.systems.reduce((sum, s) => sum + s.position.y, 0) / map.systems.length : 0,
      };
    }
    const { pattern, direction } = effectivePlacement(map);
    const position = findFreePosition(source, map.systems, w, h, gap, direction, snapToGrid, pattern, bearing);
    chainChanged = true;
    mapSystemId = addSystem(system.name, system.systemClass as SystemClass, position, {
      eveSystemId: system.eveSystemId,
      effect:      system.effect as WormholeEffect,
      statics:     system.statics,
      regionName:  system.regionName,
      npcType:     system.npcType,
    });

    // If the node landed above/left of a real source, its true rendered size
    // (unknown here) may be larger than the placement cell assumed — which
    // would let it overlap the source. Schedule a one-shot gap fix that runs
    // once the node has measured. Only relevant when placed relative to an
    // actual source node (not the center-of-mass fallback).
    if (prevMapSystemId && map.systems.some((s) => s.id === prevMapSystemId)) {
      const fixY = position.y < source.y; // placed above the source
      const fixX = position.x < source.x; // placed left of the source
      if (fixY || fixX) registerPlacementFix(mapSystemId, prevMapSystemId, fixY, fixX);
    }
  }

  // `teleported` records the system but draws no connection: a clone jump puts
  // the pilot somewhere with no hole between the two, and drawing one invents a
  // wormhole that was never there.
  let jumpConnId: string | null = null;
  if (!teleported
      && canAdd && prevMapSystemId && prevMapSystemId !== mapSystemId && map.systems.some((s) => s.id === prevMapSystemId)) {
    const freshConnections = useMapStore.getState().map.connections;
    const existingConn = freshConnections.find(
      (c) =>
        (c.sourceId === prevMapSystemId && c.targetId === mapSystemId) ||
        (c.sourceId === mapSystemId && c.targetId === prevMapSystemId),
    );
    if (existingConn) {
      // Physically jumping the link is proof it's live — un-quarantine if broken.
      if (existingConn.broken) updateConnection(existingConn.id, { broken: false });
      jumpConnId = existingConn.id;
    } else {
      const placed = useMapStore.getState().map.systems;
      const srcPos = placed.find((s) => s.id === prevMapSystemId)?.position;
      const tgtPos = placed.find((s) => s.id === mapSystemId)?.position;
      const { sourceHandle, targetHandle } = srcPos && tgtPos
        ? routeHandles({}, srcPos, tgtPos, flowerDirection(useMapStore.getState().map))
        : { sourceHandle: 'right' as const, targetHandle: 'left' as const };
      jumpConnId = addConnection(prevMapSystemId, mapSystemId, sourceHandle, targetHandle);
      chainChanged = true;
    }
  }
  // A new system or link: redraw the chain if the map asks for it.
  if (chainChanged) scheduleAutoRedraw();

  // A jump resolved — real tracking and the jump simulator both funnel through
  // here. If it crossed a wormhole (not a stargate — whJumpConfirm checks the
  // connection's gate classification), record where the source's hole leads.
  // Holes already pinned to a system are filtered out inside whJumpConfirm.
  if (jumpConnId && prevMapSystemId) {
    // Number the arrival first, so a bookmark copied for this jump can wait for it.
    requestChainNumber(map.id, prevMapSystemId, mapSystemId, jumpConnId);
    void maybeConfirmWhJump({
      mapId:           map.id,
      fromMapSystemId: prevMapSystemId,
      toEveSystemId:   system.eveSystemId,
      toClass:         arrivalClass(system.systemClass, system.regionName),
      toName:          system.name,
      connId:          jumpConnId,
      toMapSystemId:   mapSystemId,
    });
    // Log this crossing for the jump log (wormhole connections only — the callback
    // itself gates on the connection's gate classification). Intel only.
    onJump?.({ connId: jumpConnId, fromMapSystemId: prevMapSystemId, toMapSystemId: mapSystemId });
  }

  return mapSystemId;
}

/**
 * One jump through the "don't track K-space" filter, funnelling to `applyJump`.
 * Shared by the live tracker AND `nexumDebug.simulateJumps`, so the simulator
 * reproduces exactly what real flying records.
 *
 * With `skipKspace` off it's a plain `applyJump`. With it on, only the K-space
 * systems bordering a J-space jump are recorded: the first entered from J-space,
 * and the last before jumping back into J-space (added retroactively here).
 * Intermediate K-space is dropped. Returns the resulting map-system id (or null
 * when nothing was recorded) plus how the caller should advance its connection
 * anchor: a node id, null (clear), or 'keep' (a skipped system must not become
 * the anchor). `prev` is the previous PHYSICAL system, mapped or not.
 */
export function applyTrackedJump(
  curr: JumpSystem,
  prev: JumpSystem | null,
  prevMapSystemId: string | null,
  opts: { skipKspace: boolean; canAdd: boolean; teleported?: boolean },
  onJump?: OnConnectionJump,
): { mapSystemId: string | null; anchor: string | null | 'keep' } {
  const tp = opts.teleported ?? false;
  const skip = opts.skipKspace && opts.canAdd;
  const systems = () => useMapStore.getState().map.systems;

  if (skip && isKspaceSkip(curr.systemClass)) {
    // Warm this system's stargate neighbours so the NEXT hop out of it can be
    // classified (gate vs wormhole) synchronously.
    prefetchStargateNeighbors(curr.eveSystemId);
    // Arriving in K-space: keep it when jumping in FROM J-space (the first
    // K-space of this excursion), OR when the hop from a previous K-space system
    // was NOT via a stargate — non-adjacent K-space systems mean a wormhole /
    // Ansiblex was used, and that connection is exactly what the map is for.
    // Only a plain gate hop through intermediate K-space is dropped.
    const fromJspace = prev !== null && !isKspaceSkip(prev.systemClass);
    const viaWormhole = prev !== null && isKspaceSkip(prev.systemClass)
      && isDefiniteWormholeHop(prev.eveSystemId, curr.eveSystemId);
    if (fromJspace) {
      // First K-space of this excursion, entered from J-space: the J-space
      // departure is the live anchor, so connect straight from it.
      const mapSystemId = applyJump(curr, prevMapSystemId, true, onJump, tp);
      return { mapSystemId, anchor: mapSystemId };
    }
    if (viaWormhole) {
      // Wormhole / Ansiblex out of a K-space system into another K-space one.
      // The departure system (`prev`) may itself have been a skipped gate
      // arrival, in which case the anchor (`prevMapSystemId`) is a stale, far-off
      // system — connecting from it would fabricate a bogus link and record the
      // crossing against the wrong system's holes. Connect from the ACTUAL
      // departure, adding it if it was skipped, exactly like the K-space ->
      // J-space jump below.
      const prevOnMap = systems().find((s) => s.eveSystemId === prev!.eveSystemId)?.id ?? null;
      const source = prevOnMap ?? applyJump(prev!, null, true, undefined, tp);
      const mapSystemId = applyJump(curr, source, true, onJump, tp);
      return { mapSystemId, anchor: mapSystemId };
    }
    return { mapSystemId: systems().find((s) => s.eveSystemId === curr.eveSystemId)?.id ?? null, anchor: 'keep' };
  }

  if (skip && prev !== null && isKspaceSkip(prev.systemClass)) {
    // Arriving in J-space (or Pochven) from K-space: record the K-space system
    // we jumped from — retroactively if it was skipped — and link it to here.
    const prevOnMap = systems().find((s) => s.eveSystemId === prev.eveSystemId)?.id ?? null;
    const source = prevOnMap ?? applyJump(prev, null, true, undefined, tp); // add the last K-space isolated
    const mapSystemId = applyJump(curr, source, true, onJump, tp); // then connect it through
    return { mapSystemId, anchor: mapSystemId };
  }

  const mapSystemId = applyJump(curr, prevMapSystemId, opts.canAdd, onJump, tp);
  return { mapSystemId, anchor: mapSystemId };
}

/**
 * Map-side reaction to character location changes. The actual polling lives
 * in `useCharacterLocation` (10s, module-level, shared with the sidebar);
 * this hook just runs map-mutation side-effects whenever the location data
 * advances and a map is active.
 */
/** Whether a location read belongs to the character being followed. Not
 *  before the first read, and not the previous character's lingering one. */
export function isFollowedLocation(owner: number | null, followed: number | null): boolean {
  return owner != null && owner === followed;
}

export function useLocationTracking(enabled: boolean) {
  const location = useCharacterLocation();
  // When the location was last READ successfully, not when it last changed. The
  // gap between consecutive reads is what says whether a jump can be trusted.
  const checkedAt = useCharacterLocationCheckedAt();
  const { user } = useAuth();
  // The effective acting character (pin, else this tab's own character). Any
  // change to it must reset the jump refs below, so the new character's system
  // isn't linked back to the previous character's as a bogus connection.
  const followedId = useMapStore((s) => s.routeOrigin?.charId ?? null) ?? user?.id ?? null;
  // Whose location `location` actually is. Just after switching character it's
  // still the previous one's until the new read lands.
  const locationOwner = useCharacterLocationOwner();
  // Who may grow the map by flying: editors, and contributors recording their
  // own movement (the server verifies they really are where the add says).
  const canEdit  = useCanTrackJumps();
  const lastEveSystemId = useRef<number | null>(null);
  const lastMapSystemId = useRef<string | null>(null);
  const lastActiveMapId = useRef<string | null>(null);
  // The character we were following on the last pass. Switching the followed
  // character must reset the jump refs (see below) so the new character's
  // current system isn't drawn as a jump FROM the previous character's system.
  const lastFollowedId = useRef<number | null>(null);
  // The pilot's previous PHYSICAL system (whether or not it was recorded on the
  // map). Needed for the "don't track K-space" option, which has to look at the
  // departure system's class — and retroactively add the last K-space system
  // when the pilot jumps from it into J-space.
  const prevPhysical = useRef<JumpSystem | null>(null);
  // The eve system we last auto-selected. Guards the "follow the character"
  // selection so it fires only on a GENUINE move — not when ESI's online flag
  // flickers (which resets lastEveSystemId and would otherwise re-select the
  // same system, yanking the user off whatever they'd manually clicked).
  const lastSelectedEveId = useRef<number | null>(null);
  // The ship's ITEM id when we last saw the pilot — the specific hull, not its
  // type. Fly a hole or a gate and it's the same hull the whole way; die or
  // activate a jump clone and you wake in a different one. The type alone
  // isn't enough: being podded while already in a pod, or clone jumping from a
  // pod, is Capsule to Capsule and looks like nothing changed.
  const lastShipItemId = useRef<number | null>(null);
  // The previous successful location read, for measuring the gap to this one.
  const lastCheckedAt = useRef<number | null>(null);
  // Whether the pilot was docked when we last saw them. Half of the clone-jump
  // test — you jump from docked to docked, and neither end can be in space.
  const lastDocked = useRef<boolean>(false);

  useEffect(() => {
    if (!enabled) return;
    const { map, selectSystem, setCurrentSystem } = useMapStore.getState();

    // No active map loaded yet (mid switchMap / first paint) — wait for the
    // next location update rather than racing addSystem against an empty store.
    if (!map.id) return;

    // Reset refs when the active map changes OR the followed character changes.
    // A new followed character's current system must not be linked back to the
    // previous character's last system (a bogus cross-character connection).
    if (map.id !== lastActiveMapId.current || followedId !== lastFollowedId.current) {
      lastActiveMapId.current = map.id;
      lastFollowedId.current = followedId;
      lastEveSystemId.current = null;
      lastMapSystemId.current = null;
      lastSelectedEveId.current = null;
      prevPhysical.current = null;
      lastShipItemId.current = null;
      lastCheckedAt.current = null;
      lastDocked.current = false;
    }

    // Still the previous character's location (the switch's first read hasn't
    // landed): take nothing from it. Recording it would make the followed
    // character's real system look like a jump from the other character's,
    // and auto-add a connection between them.
    if (!isFollowedLocation(locationOwner, followedId)) return;

    const system = location.system;
    if (!location.online || !system) {
      // Offline -- or ESI's online flag flickering, which it does. Forget only
      // where the pilot IS, never where they came from: wiping the jump anchor
      // here meant the next jump after a flicker drew no connection and landed
      // the new system away from the chain (a gate hop Col -> Tegheon, both
      // known, left unlinked). A pilot can't move while logged off, so the
      // next online read connecting from the last system is right; a long
      // gap is still caught by the unobserved check, because lastCheckedAt
      // keeps the last ONLINE read rather than being reset.
      lastEveSystemId.current = null;
      setCurrentSystem(null);
      return;
    }

    // Did they fly here, or wake up here?
    //
    // Both tests below are computed and recorded BEFORE the unchanged-system
    // return further down. Swapping ship or docking while sitting still has to
    // update what we remember, or the next genuine jump would compare against a
    // stale reading and lose its connection.
    const shipItemIdNow = location.ship?.itemId ?? null;
    const hullChanged =
      lastShipItemId.current != null && shipItemIdNow != null
      && lastShipItemId.current !== shipItemIdNow;
    if (shipItemIdNow != null) lastShipItemId.current = shipItemIdNow;
    const dockedBefore = lastDocked.current;
    lastDocked.current = location.docked;
    // Docked at both ends — see cloneJumpedBetween. Read before the ref is
    // updated below, so it compares the PREVIOUS reading with this one.
    const cloneJumped = cloneJumpedBetween(dockedBefore, location.docked);

    // Woke up in a pod somewhere else. Getting podded always ends the same way:
    // a BRAND NEW capsule at your medical clone, which is routinely a trade hub
    // on the far side of the cluster. Connecting that to the hole you died at
    // asserts a wormhole straight into Jita.
    //
    // Distinct from the clone-jump test above, and neither subsumes the other:
    // a death happens in space, so it is not docked at both ends, and a clone
    // jump is capsule to capsule, so it changes no hull.
    //
    // It does not re-break the case the hull check was careful about — being
    // podded AT a hole and then jumping through it in the pod. The hull change
    // is consumed by the poll that sees the death (same system, and
    // lastShipItemId is updated before the unchanged-system return above), so
    // the later jump compares pod against the same pod and draws its connection
    // normally. Only a death and a hole jump inside one poll interval would lose
    // it, and a missing connection a scout re-adds beats a false one that makes
    // the map lie about topology.
    const wokeInPod = arrivedInPod(hullChanged, location.ship?.typeId);

    // How long since the last SUCCESSFUL read. A pilot who has been unobserved
    // for minutes may have crossed several systems, so the change we are looking
    // at is not necessarily one jump: connecting its ends would assert a hole
    // that does not exist, which is worse than drawing nothing. A missing
    // connection is obvious and a scout adds it; a false one makes the map lie
    // about topology and routes people through a hole that isn't there.
    const prevCheckedAt = lastCheckedAt.current;
    if (checkedAt != null) lastCheckedAt.current = checkedAt;
    const unobserved = prevCheckedAt != null && checkedAt != null
      && checkedAt - prevCheckedAt > MAX_TRACKING_GAP_MS;

    // Same treatment as a clone jump: record the system, draw no connection.
    const respawned = respawnedDocked(location.ship != null, dockedBefore, location.docked);
    const teleported = cloneJumped || wokeInPod || respawned || unobserved;

    if (system.eveSystemId === lastEveSystemId.current) return;

    let prevMapSystemId = lastMapSystemId.current;
    // The previous system may have been removed from the map by another
    // client while we were elsewhere — drop the stale ref so we fall through
    // to the center-of-mass placement instead of `{x:200,y:0}`.
    if (prevMapSystemId && !map.systems.some((s) => s.id === prevMapSystemId)) {
      prevMapSystemId = null;
      lastMapSystemId.current = null;
    }
    lastEveSystemId.current = system.eveSystemId;

    const curr: JumpSystem = {
      eveSystemId: system.eveSystemId,
      name:        system.name,
      systemClass: system.systemClass,
      effect:      system.effect,
      statics:     system.statics,
      regionName:  system.regionName ?? null,
      npcType:     system.npcType ?? null,
      bearing:     system.bearing ?? null,
      star:        system.star ?? null,
    };
    rememberStar(system.eveSystemId, system.star);
    const prev = prevPhysical.current;
    prevPhysical.current = curr; // remember the physical location for the next jump
    // Flying is using nexum: keeps the idle pause off while the pilot jumps.
    if (prev) noteActivity();

    // When this tab follows a PINNED character (a routeOrigin override, not the
    // session-active one), keep that override's location live as they fly — so
    // route calcs and centring track their current system, not the pin-time
    // snapshot. Only the location fields change; charId / name are preserved.
    if (followedId != null) {
      const ro = useMapStore.getState().routeOrigin;
      if (ro && ro.charId === followedId) {
        useMapStore.getState().setRouteOrigin({
          ...ro,
          eveSystemId: system.eveSystemId,
          systemName:  system.name,
          systemClass: system.systemClass,
        });
      }
    }

    // A locked map never grows from passive tracking, nor does one a readonly
    // user is viewing; track-jumps off opts out of auto-add too.
    const trackJumps = useMapStore.getState().trackJumps;
    const canAdd = trackJumps && !map.locked && canEdit;
    // On a corp/alliance map the map-level policy overrides everyone's personal
    // setting; personal maps keep using the per-user setting.
    const skipKspace = (map.isCorpMap || map.isAllianceMap)
      ? !!map.skipKspace
      : readUserSetting<boolean>('nexum.tracking.skipKspace', false);

    // Log this pilot's own wormhole crossings to the connection jump log (shared
    // intel), when we know their ship; attributed to the acting character (a
    // pinned alt or this tab's own char), verified server-side. A gate crossing
    // only marks the link used, so it doesn't expire. Fires only for a real
    // mapped connection, and never mutates mass.
    const shipTypeId = location.ship?.typeId ?? null;
    const onJump: OnConnectionJump | undefined = canAdd
      ? ({ connId, fromMapSystemId, toMapSystemId }) => recordConnectionJump({
          mapId: map.id, connId, fromMapSystemId, toMapSystemId, shipTypeId, actingCharId: followedId,
        })
      : undefined;

    const { mapSystemId, anchor } = applyTrackedJump(curr, prev, prevMapSystemId, { skipKspace, canAdd, teleported }, onJump);
    if (anchor !== 'keep') lastMapSystemId.current = anchor;

    if (mapSystemId === null) {
      // On an untracked system (skipped K-space, or can't-add and not on map).
      setCurrentSystem(null);
      return;
    }

    setCurrentSystem(mapSystemId);
    // Follow the character onto the new system only when it's genuinely a
    // different system than the one we last auto-selected. An ESI online-status
    // flicker resets lastEveSystemId (above), which would otherwise re-run this
    // for the SAME system and steal a selection the user made by hand.
    if (system.eveSystemId !== lastSelectedEveId.current) {
      lastSelectedEveId.current = system.eveSystemId;
      selectSystem(mapSystemId, { fromJump: true });
    }
  }, [enabled, location, checkedAt, canEdit, followedId, locationOwner]);
}
