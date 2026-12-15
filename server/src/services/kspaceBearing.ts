import { db } from '../db.js';

// Which way a K-space system lies across New Eden, so a wormhole's K-space
// exits can be placed on the map on the side they really are: Amarr space one
// way, Caldari another. Measured on CCP's flat star map (pos2d) from the
// middle of K-space, as a screen angle: 0 is east (right), PI/2 south (down).

const KSPACE = new Set(['HS', 'LS', 'NS']);

let centre: Promise<{ x: number; y: number } | null> | null = null;

/** The middle of K-space on the flat star map: read once, then kept. */
function kspaceCentre(): Promise<{ x: number; y: number } | null> {
  centre ??= db.query<{ x: number | null; y: number | null }>(
    `SELECT (MIN(pos2d_x) + MAX(pos2d_x)) / 2 AS x, (MIN(pos2d_y) + MAX(pos2d_y)) / 2 AS y
       FROM solar_systems WHERE class = ANY($1::text[])`,
    [[...KSPACE]],
  ).then(({ rows }) => (rows[0]?.x != null && rows[0]?.y != null ? { x: Number(rows[0].x), y: Number(rows[0].y) } : null))
    .catch(() => { centre = null; return null; });
  return centre;
}

/** The pure part: null unless it's a K-space system with a known position. */
export function bearingFrom(
  systemClass: string | null | undefined, x: number | null | undefined, y: number | null | undefined,
  c: { x: number; y: number } | null,
): number | null {
  if (!c || x == null || y == null || !systemClass || !KSPACE.has(systemClass)) return null;
  const dx = Number(x) - c.x, dy = Number(y) - c.y;
  if (dx === 0 && dy === 0) return null;
  // The star map grows up; the screen grows down.
  return Math.atan2(dy === 0 ? 0 : -dy, dx);
}

/** The screen angle from one point on the star map to another (same
 *  convention as bearingFrom), or null when either is unknown or they match. */
export function bearingBetween(
  ax: number | null | undefined, ay: number | null | undefined,
  bx: number | null | undefined, by: number | null | undefined,
): number | null {
  if (ax == null || ay == null || bx == null || by == null) return null;
  return bearingFrom('HS', bx, by, { x: Number(ax), y: Number(ay) });
}

export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** A system row with pos2d (`px`, `py`) and `systemClass`: the same row with
 *  `bearing` (from the middle of K-space) and `star` (its spot on the star map,
 *  so the next K-space system can be placed relative to it) in place of the
 *  raw position. Both null outside K-space. */
export async function withBearing<T extends { systemClass?: string | null; px?: number | null; py?: number | null }>(
  row: T,
): Promise<Omit<T, 'px' | 'py'> & { bearing: number | null; star: { x: number; y: number } | null }> {
  const { px, py, ...rest } = row;
  const b = bearingFrom(row.systemClass, px, py, await kspaceCentre());
  return {
    ...rest,
    bearing: b == null ? null : round3(b),
    // Only where a bearing is meaningful: K-space with a known position.
    star: b == null || px == null || py == null ? null : { x: Number(px), y: Number(py) },
  };
}
