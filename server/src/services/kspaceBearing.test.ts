import { describe, it, expect, vi } from 'vitest';

vi.mock('../db.js', () => ({ db: { query: vi.fn() } }));

import { bearingFrom } from './kspaceBearing.js';

const C = { x: 0, y: 0 };

describe('K-space bearing', () => {
  it('is a screen angle: the star map grows up, the screen down', () => {
    expect(bearingFrom('HS', 10, 0, C)).toBeCloseTo(0);           // east
    expect(bearingFrom('NS', 0, 10, C)).toBeCloseTo(-Math.PI / 2); // up the star map = up the screen
    expect(bearingFrom('LS', 0, -10, C)).toBeCloseTo(Math.PI / 2);
    expect(bearingFrom('LS', -10, 0, C)).toBeCloseTo(Math.PI);
  });

  it('is null for anything but K-space with a known position', () => {
    expect(bearingFrom('C3', 10, 0, C)).toBeNull();
    expect(bearingFrom('Pochven', 10, 0, C)).toBeNull();
    expect(bearingFrom('HS', null, 0, C)).toBeNull();
    expect(bearingFrom('HS', 10, 0, null)).toBeNull();
    expect(bearingFrom('HS', 0, 0, C)).toBeNull();
  });
});

import { bearingBetween } from './kspaceBearing.js';

describe('bearing between two systems', () => {
  it('measures from the first to the second, screen-style', () => {
    expect(bearingBetween(5, 5, 10, 5)).toBeCloseTo(0);
    expect(bearingBetween(5, 5, 5, 10)).toBeCloseTo(-Math.PI / 2);
    expect(bearingBetween(5, 5, 5, 5)).toBeNull();
    expect(bearingBetween(null, 5, 5, 5)).toBeNull();
  });
});
