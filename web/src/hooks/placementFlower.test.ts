import { describe, expect, it, vi } from 'vitest';

vi.mock('./useUserSetting', () => ({ readUserSetting: (_k: string, d: unknown) => d }));

import { findFreePosition, flowerOffsets, normalizePlacementPattern } from './useLocationTracking';

const W = 200, H = 60, GAP = 60;
const stepX = 200 + GAP, stepY = 60 + GAP;
const box = (x: number, y: number) => ({ position: { x, y } });

// Place `n` systems one after another off a source at the origin.
function fan(n: number, pattern: 'clockwise' | 'flower', direction: 'east' | 'south' = 'east') {
  const systems = [box(0, 0)];
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i++) {
    const p = findFreePosition({ x: 0, y: 0 }, systems, W, H, GAP, direction, false, pattern);
    out.push(p);
    systems.push(box(p.x, p.y));
  }
  return out;
}

describe('flower placement', () => {
  it('goes level, above, below, then further out, all in the next column', () => {
    expect(fan(5, 'flower')).toEqual([
      { x: stepX, y: 0 },
      { x: stepX, y: -stepY },
      { x: stepX, y: stepY },
      { x: stepX, y: -2 * stepY },
      { x: stepX, y: 2 * stepY },
    ]);
  });

  it('skips a slot something already sits in', () => {
    const systems = [box(0, 0), box(stepX, -stepY)];
    const p = findFreePosition({ x: 0, y: 0 }, [...systems, box(stepX, 0)], W, H, GAP, 'east', false, 'flower');
    expect(p).toEqual({ x: stepX, y: stepY });
  });

  it('opens towards the placement direction (south: below, then right, then left)', () => {
    expect(flowerOffsets('south').slice(0, 3)).toEqual([[0, 1], [1, 1], [-1, 1]]);
  });

  it('clockwise is unchanged: right, then below', () => {
    expect(fan(2, 'clockwise')).toEqual([{ x: stepX, y: 0 }, { x: 0, y: stepY }]);
  });

  it('only "flower" turns it on', () => {
    expect(normalizePlacementPattern('flower')).toBe('flower');
    expect(normalizePlacementPattern(undefined)).toBe('clockwise');
    expect(normalizePlacementPattern('nonsense')).toBe('clockwise');
  });
});
