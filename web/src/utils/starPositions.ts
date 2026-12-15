// K-space systems' spots on CCP's flat star map, as the server sends them with
// a system (location, system lookups). Remembered for the session so that when
// a pilot gates on, the system they came from is known and the new one can be
// placed on the side of it where it really lies.

export type StarPos = { x: number; y: number };

const seen = new Map<number, StarPos>();

export function rememberStar(eveSystemId: number | null | undefined, star: StarPos | null | undefined): void {
  if (eveSystemId == null || !star || !Number.isFinite(star.x) || !Number.isFinite(star.y)) return;
  seen.set(eveSystemId, star);
}

export function starOf(eveSystemId: number | null | undefined): StarPos | undefined {
  return eveSystemId == null ? undefined : seen.get(eveSystemId);
}

/** Screen angle from `a` to `b` (0 east, PI/2 south; the star map grows up,
 *  the screen down), or null when either is unknown or they match. */
export function starBearing(a: StarPos | null | undefined, b: StarPos | null | undefined): number | null {
  if (!a || !b) return null;
  const dx = b.x - a.x, dy = b.y - a.y;
  if (dx === 0 && dy === 0) return null;
  return Math.atan2(dy === 0 ? 0 : -dy, dx);
}
