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

// Ids asked for already (in flight or answered, found or not), so a map's
// systems are only ever looked up once a session.
const asked = new Set<number>();
const BATCH = 300;

/** Look up the star map spots of these systems that haven't been asked for
 *  yet, in batches. Best effort: a failure just leaves the usual placement. */
export async function loadStars(
  eveSystemIds: (number | null | undefined)[],
  fetcher: (url: string) => Promise<Record<string, StarPos>>,
): Promise<void> {
  const want = [...new Set(eveSystemIds.filter((id): id is number => id != null && !asked.has(id) && !seen.has(id)))];
  for (const id of want) asked.add(id);
  for (let i = 0; i < want.length; i += BATCH) {
    const chunk = want.slice(i, i + BATCH);
    try {
      const got = await fetcher(`/api/systems/stars?ids=${chunk.join(',')}`);
      for (const [id, star] of Object.entries(got)) rememberStar(Number(id), star);
    } catch {
      for (const id of chunk) asked.delete(id); // try again next time
    }
  }
}

/** Screen angle from `a` to `b` (0 east, PI/2 south; the star map grows up,
 *  the screen down), or null when either is unknown or they match. */
export function starBearing(a: StarPos | null | undefined, b: StarPos | null | undefined): number | null {
  if (!a || !b) return null;
  const dx = b.x - a.x, dy = b.y - a.y;
  if (dx === 0 && dy === 0) return null;
  return Math.atan2(dy === 0 ? 0 : -dy, dx);
}
