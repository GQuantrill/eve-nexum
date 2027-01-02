// Tidy layout, level 2: where each region's blob goes. Each region is already
// laid out in its own true shape; here the regions are put where they lie in
// New Eden relative to each other (Venal far north, the Citadel west
// of the Forge), scaled so neighbouring regions sit about one blob apart, then
// pushed apart wherever two would overlap. Pushing only ever moves two regions
// away from each other, so which side one lies on is kept.

export interface RegionBlob {
  w: number; h: number;
  /** The region's middle on the star map, screen-oriented (y grows down). */
  cx: number; cy: number;
}

/**
 * Regions joined by stargates (border gates). `pa` / `pb` are where the border
 * systems sit inside blob `a` / `b` (their middle, from the blob's top left).
 */
export interface RegionLink { a: number; b: number; pa: { x: number; y: number }; pb: { x: number; y: number } }

/** Top-left corner of each blob, the first at or after (0, 0). */
export function packRegions(blobs: RegionBlob[], gap: number, links: RegionLink[] = []): { x: number; y: number }[] {
  if (blobs.length === 0) return [];
  if (blobs.length === 1) return [{ x: 0, y: 0 }];

  // Scale: the median distance to the nearest other region becomes one
  // typical blob plus the gap.
  const nn: number[] = [];
  for (let a = 0; a < blobs.length; a++) {
    let best = Infinity;
    for (let b = 0; b < blobs.length; b++) {
      if (a === b) continue;
      const d = Math.hypot(blobs[a].cx - blobs[b].cx, blobs[a].cy - blobs[b].cy);
      if (d > 0 && d < best) best = d;
    }
    if (best < Infinity) nn.push(best);
  }
  nn.sort((x, y) => x - y);
  const sizes = blobs.map((b) => Math.max(b.w, b.h)).sort((x, y) => x - y);
  const size = sizes[Math.floor(sizes.length / 2)];
  const med = nn.length ? nn[Math.floor(nn.length / 2)] : 0;
  const scale = med > 0 ? (size + gap) / med : 1;

  // Centres on the canvas.
  const c = blobs.map((b, i) => ({ x: b.cx * scale + (i % 3) * 1e-3, y: b.cy * scale + (i % 5) * 1e-3 }));

  const separate = () => {
    for (let pass = 0; pass < 500; pass++) {
      let moved = false;
      for (let a = 0; a < blobs.length; a++) {
        for (let b = a + 1; b < blobs.length; b++) {
          const dx = c[b].x - c[a].x, dy = c[b].y - c[a].y;
          const ox = (blobs[a].w + blobs[b].w) / 2 + gap - Math.abs(dx);
          const oy = (blobs[a].h + blobs[b].h) / 2 + gap - Math.abs(dy);
          if (ox <= 0 || oy <= 0) continue;
          // Apart along the axis that needs the shorter push, half each.
          if (ox < oy) {
            const p = (ox / 2) * (dx < 0 ? -1 : 1);
            c[a].x -= p; c[b].x += p;
          } else {
            const p = (oy / 2) * (dy < 0 ? -1 : 1);
            c[a].y -= p; c[b].y += p;
          }
          moved = true;
        }
      }
      if (!moved) break;
    }
  };
  separate();

  // Regions joined by gates: pull each pair together until their border
  // systems are about a gap apart (as on Dotlan, where the gate between two
  // regions is a short hop), then push apart again wherever that made two
  // overlap. Each step moves a pair straight along the line between their
  // border systems and only by part of the way, so a region keeps its side.
  if (links.length) {
    const reach = gap * 2;
    for (let round = 0; round < 80; round++) {
      let pulled = false;
      for (const l of links) {
        const ax = c[l.a].x - blobs[l.a].w / 2 + l.pa.x, ay = c[l.a].y - blobs[l.a].h / 2 + l.pa.y;
        const bx = c[l.b].x - blobs[l.b].w / 2 + l.pb.x, by = c[l.b].y - blobs[l.b].h / 2 + l.pb.y;
        const dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy);
        if (d <= reach) continue;
        const step = ((d - reach) / 2) * 0.3;
        c[l.a].x += (dx / d) * step; c[l.a].y += (dy / d) * step;
        c[l.b].x -= (dx / d) * step; c[l.b].y -= (dy / d) * step;
        pulled = true;
      }
      separate();
      if (!pulled) break;
    }
  }

  const tl = c.map((p, i) => ({ x: p.x - blobs[i].w / 2, y: p.y - blobs[i].h / 2 }));
  const mx = Math.min(...tl.map((p) => p.x)), my = Math.min(...tl.map((p) => p.y));
  return tl.map((p) => ({ x: p.x - mx, y: p.y - my }));
}
