import { describe, it, expect } from 'vitest';
import { resolveCollisions, type CollisionBox } from './nodeCollisions';

const box = (id: string, x: number, y: number, fixed = false): CollisionBox => ({ id, x, y, w: 200, h: 100, fixed });
const overlaps = (a: CollisionBox, b: CollisionBox) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('resolveCollisions', () => {
  it('pushes a system off the one just dropped on it, leaving the dropped one put', () => {
    const out = resolveCollisions([box('dropped', 0, 0, true), box('other', 50, 30)], { margin: 20 });
    expect(out.has('dropped')).toBe(false);
    // Smaller move is down: 100 + 20 - 30 = 90.
    expect(out.get('other')).toEqual({ x: 50, y: 120 });
  });

  it('never moves a locked system', () => {
    const out = resolveCollisions([box('dropped', 0, 0, true), box('locked', 50, 30, true)]);
    expect(out.size).toBe(0);
  });

  it('leaves systems that already have room alone', () => {
    expect(resolveCollisions([box('a', 0, 0, true), box('b', 300, 0)]).size).toBe(0);
  });

  it('clears a knock-on overlap the first push causes', () => {
    const boxes = [box('dropped', 0, 0, true), box('b', 0, 60), box('c', 0, 180)];
    const out = resolveCollisions(boxes, { margin: 20 });
    const after = boxes.map((b) => ({ ...b, ...(out.get(b.id) ?? {}) }));
    for (let i = 0; i < after.length; i++) for (let j = i + 1; j < after.length; j++) {
      expect(overlaps(after[i], after[j])).toBe(false);
    }
  });

  it('lands moves on the grid, away from the push', () => {
    const out = resolveCollisions([box('dropped', 0, 0, true), box('other', 50, 30)], { margin: 15, grid: 20 });
    // 30 + 85 = 115, rounded up (away) to 120 -- not down to 100.
    expect(out.get('other')).toEqual({ x: 50, y: 120 });
  });
});
