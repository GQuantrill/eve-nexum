// Where new systems go: the placement direction and pattern, from the map's
// own layout when it sets one, else this pilot's settings. Kept free of the
// store so the store and the edge helpers can use it too.
import { readUserSetting } from '../hooks/useUserSetting';

export type PlacementDirection = 'east' | 'south' | 'west' | 'north';

// Legacy 'horizontal'/'vertical' settings map to east/south.
export function normalizePlacement(v: string | null | undefined): PlacementDirection {
  switch (v) {
    case 'south':
    case 'vertical': return 'south';
    case 'west':     return 'west';
    case 'north':    return 'north';
    default:         return 'east'; // 'east' / 'horizontal' / unset
  }
}

// 'clockwise' rings round the source. 'flower' (experimental) fans out into
// the next column in the preferred direction: level with the source first,
// then one row to one side, one to the other, two each way and so on, so a
// system's branches line up in a column like a tree.
export type PlacementPattern = 'clockwise' | 'flower';
export const PLACEMENT_PATTERN_KEY = 'nexum.map.placementPattern';
export const normalizePlacementPattern = (v: string | null | undefined): PlacementPattern =>
  v === 'flower' ? 'flower' : 'clockwise';
export const readPlacementPattern = (): PlacementPattern =>
  normalizePlacementPattern(readUserSetting<string>(PLACEMENT_PATTERN_KEY, 'clockwise'));

// Out of a wormhole into K-space, or along a gate trail, a new system goes on
// the side it really lies on the star map. On unless the pilot turns it off,
// then every new system follows the direction and pattern alone.
export const PLACE_BY_STARS_KEY = 'nexum.map.placeByStars';
export const readPlaceByStars = (): boolean => readUserSetting<boolean>(PLACE_BY_STARS_KEY, true) !== false;

/** How new systems are placed on `map`: its own layout when it sets one
 *  (shared maps: one layout for everyone), else this pilot's settings. */
export function effectivePlacement(map: {
  placementPattern?: '' | PlacementPattern; placementDirection?: PlacementDirection;
}): { pattern: PlacementPattern; direction: PlacementDirection } {
  if (map.placementPattern) {
    return { pattern: map.placementPattern, direction: normalizePlacement(map.placementDirection) };
  }
  return {
    pattern: readPlacementPattern(),
    direction: normalizePlacement(readUserSetting<string>('nexum.map.placement', 'east')),
  };
}

/** The direction a flower map grows in, or null when `map` isn't flower. */
export function flowerDirection(map: Parameters<typeof effectivePlacement>[0]): PlacementDirection | null {
  const { pattern, direction } = effectivePlacement(map);
  return pattern === 'flower' ? direction : null;
}
