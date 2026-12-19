// When a nearby threat should alert: once, on coming into range.
//
// Coming back into range of the same system stays quiet until the pilot has
// been out of it for a while. Routing through mapped wormholes, the distance
// jumps about on every hop: the system just entered isn't linked to the chain
// yet, so for a moment the threat a hole or two back looks far away, then near
// again. Each of those used to alert afresh.

/** How long out of a system's range before it can alert again. */
export const REALERT_MS = 30 * 60_000;

export interface ProximityGate {
  /** Feed the latest answer. `known` is false when it says nothing either way
   *  (no location, a failed lookup). Returns true when to alert. */
  update(nearest: { systemId: number; jumps: number } | null, threshold: number, known: boolean, now: number): boolean;
}

export function createProximityGate(): ProximityGate {
  let current: number | null = null;
  const lastNear = new Map<number, number>();
  return {
    update(nearest, threshold, known, now) {
      if (nearest && nearest.jumps <= threshold) {
        const last = lastNear.get(nearest.systemId);
        const alert = current === null && (last === undefined || now - last >= REALERT_MS);
        current = nearest.systemId;
        lastNear.set(current, now);
        return alert;
      }
      if (known && current !== null) {
        lastNear.set(current, now); // out of range from now
        current = null;
      }
      return false;
    },
  };
}
