import { describe, it, expect } from 'vitest';
import { packRegions, type RegionBlob } from './regionPack.js';

const GAP = 190;
const overlaps = (blobs: RegionBlob[], at: { x: number; y: number }[]) => {
  for (let a = 0; a < blobs.length; a++) for (let b = a + 1; b < blobs.length; b++) {
    if (at[a].x < at[b].x + blobs[b].w && at[b].x < at[a].x + blobs[a].w
      && at[a].y < at[b].y + blobs[b].h && at[b].y < at[a].y + blobs[a].h) return true;
  }
  return false;
};

describe('packRegions', () => {
  it('keeps each region on its side of the others, and none overlap', () => {
    // A cross: north, south, east, west of a middle region, at uneven distances.
    const blobs: RegionBlob[] = [
      { w: 270, h: 175, cx: 0, cy: 0 },
      { w: 600, h: 400, cx: 0, cy: -10 },  // north, close
      { w: 270, h: 175, cx: 0, cy: 40 },   // south, far
      { w: 270, h: 175, cx: 12, cy: 0 },   // east
      { w: 500, h: 175, cx: -30, cy: 1 },  // west
    ];
    const at = packRegions(blobs, GAP);
    const mid = (i: number) => ({ x: at[i].x + blobs[i].w / 2, y: at[i].y + blobs[i].h / 2 });
    expect(overlaps(blobs, at)).toBe(false);
    expect(mid(1).y).toBeLessThan(mid(0).y);
    expect(mid(2).y).toBeGreaterThan(mid(0).y);
    expect(mid(3).x).toBeGreaterThan(mid(0).x);
    expect(mid(4).x).toBeLessThan(mid(0).x);
    expect(Math.min(...at.map((p) => p.x))).toBe(0);
    expect(Math.min(...at.map((p) => p.y))).toBe(0);
  });

  it('pulls regions joined by gates together, each keeping its side', () => {
    const blobs: RegionBlob[] = [
      { w: 1000, h: 1000, cx: 0, cy: 0 },
      { w: 1000, h: 1000, cx: 30, cy: 0 },   // east, far
      { w: 270, h: 175, cx: 0, cy: 10 },     // south, not linked
    ];
    const free = packRegions(blobs, GAP);
    const linked = packRegions(blobs, GAP, [{ a: 0, b: 1, pa: { x: 1000, y: 500 }, pb: { x: 0, y: 500 } }]);
    const gapX = (at: { x: number }[]) => at[1].x - (at[0].x + blobs[0].w);
    expect(gapX(linked)).toBeLessThan(gapX(free));
    expect(gapX(linked)).toBeGreaterThanOrEqual(GAP - 1);
    expect(overlaps(blobs, linked)).toBe(false);
  });

  it('copes with one region, and with regions on the same spot', () => {
    expect(packRegions([{ w: 1, h: 1, cx: 5, cy: 5 }], GAP)).toEqual([{ x: 0, y: 0 }]);
    const same = [0, 1, 2, 3].map(() => ({ w: 270, h: 175, cx: 0, cy: 0 }));
    expect(overlaps(same, packRegions(same, GAP))).toBe(false);
  });
});
