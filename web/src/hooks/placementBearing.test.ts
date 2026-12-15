import { describe, expect, it, vi } from 'vitest';

vi.mock('./useUserSetting', () => ({ readUserSetting: (_k: string, d: unknown) => d }));

import { findFreePosition, bearingOffsets, exitBearing } from './useLocationTracking';

const W = 200, H = 60, GAP = 60;
const stepX = 200 + GAP, stepY = 60 + GAP;
const box = (x: number, y: number) => ({ position: { x, y } });
const NORTH = -Math.PI / 2, WEST = Math.PI, SOUTH_EAST = Math.PI / 4;

describe('placing a wormhole\'s K-space exits by bearing', () => {
  it('puts an exit on the side it lies, whatever the preferred direction', () => {
    const at = (b: number) => findFreePosition({ x: 0, y: 0 }, [box(0, 0)], W, H, GAP, 'east', false, 'clockwise', b);
    expect(at(NORTH)).toEqual({ x: 0, y: -stepY });
    expect(at(WEST)).toEqual({ x: -stepX, y: 0 });
    expect(at(SOUTH_EAST)).toEqual({ x: stepX, y: stepY });
  });

  it('fans several exits the same way round that side before going further out', () => {
    const systems = [box(0, 0)];
    const out: { x: number; y: number }[] = [];
    for (let i = 0; i < 3; i++) {
      const p = findFreePosition({ x: 0, y: 0 }, systems, W, H, GAP, 'east', false, 'flower', NORTH);
      out.push(p); systems.push(box(p.x, p.y));
    }
    // Straight up, then the two diagonals beside it: all above the source.
    expect(out[0]).toEqual({ x: 0, y: -stepY });
    for (const p of out) expect(p.y).toBeLessThan(0);
    expect(new Set(out.map((p) => `${p.x},${p.y}`)).size).toBe(3);
  });

  it('only ever offers slots on the bearing\'s side', () => {
    for (const [dx] of bearingOffsets(WEST)) expect(dx).toBeLessThanOrEqual(0);
    expect(bearingOffsets(WEST)[0]).toEqual([-1, 0]);
  });

  it('applies only out of a wormhole system', () => {
    expect(exitBearing('C3', 1)).toBe(1);
    expect(exitBearing('Drifter', 1)).toBe(1);
    expect(exitBearing('unknown', 1)).toBe(1);
    expect(exitBearing('HS', 1)).toBeNull();
    expect(exitBearing('NS', 1)).toBeNull();
    expect(exitBearing('Pochven', 1)).toBeNull();
    expect(exitBearing('C3', null)).toBeNull();
  });

  it('without a bearing, placement is unchanged', () => {
    const a = findFreePosition({ x: 0, y: 0 }, [box(0, 0)], W, H, GAP, 'east', false, 'clockwise');
    const b = findFreePosition({ x: 0, y: 0 }, [box(0, 0)], W, H, GAP, 'east', false, 'clockwise', null);
    expect(a).toEqual(b);
    expect(a).toEqual({ x: stepX, y: 0 });
  });
});

import { placementBearing } from './useLocationTracking';
import { rememberStar, starBearing } from '../utils/starPositions';

describe('placing a K-space system from another K-space system', () => {
  it('goes the way it lies from the source on the star map', () => {
    rememberStar(30000142, { x: 0, y: 0 });
    // Star map y grows up: a system above Jita on the star map is north on screen.
    expect(placementBearing({ systemClass: 'HS', eveSystemId: 30000142 }, { bearing: 1, star: { x: 0, y: 5 } }))
      .toBeCloseTo(-Math.PI / 2);
    expect(placementBearing({ systemClass: 'LS', eveSystemId: 30000142 }, { bearing: 1, star: { x: -5, y: 0 } }))
      .toBeCloseTo(Math.PI);
  });

  it('falls back to the usual rule when either spot is unknown, or the target is not K-space', () => {
    expect(placementBearing({ systemClass: 'HS', eveSystemId: 1 }, { bearing: 1, star: { x: 0, y: 5 } })).toBeNull();
    expect(placementBearing({ systemClass: 'HS', eveSystemId: 30000142 }, { bearing: null, star: null })).toBeNull();
  });

  it('still uses the New Eden bearing out of a wormhole', () => {
    expect(placementBearing({ systemClass: 'C4', eveSystemId: 31000001 }, { bearing: 0.5, star: { x: 1, y: 1 } })).toBe(0.5);
  });

  it('has no bearing between the same spot', () => {
    expect(starBearing({ x: 1, y: 1 }, { x: 1, y: 1 })).toBeNull();
  });
});
