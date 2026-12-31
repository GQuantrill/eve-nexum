// A pilot's own order for a list of sections (the map sidebar). The saved
// order wins; ids it doesn't know (a section added in a later version) slot in
// after the one they follow by default, so new sections show up where they
// belong rather than all at the bottom. Ids no longer offered are dropped.
export function mergeOrder<T extends string>(saved: readonly unknown[] | null | undefined, defaults: readonly T[]): T[] {
  const known = new Set<string>(defaults);
  const out: T[] = [];
  for (const id of saved ?? []) {
    if (typeof id === 'string' && known.has(id) && !out.includes(id as T)) out.push(id as T);
  }
  defaults.forEach((id, i) => {
    if (out.includes(id)) return;
    // After the nearest earlier default that is placed; first if none is.
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.indexOf(defaults[j]);
      if (k >= 0) { at = k + 1; break; }
    }
    out.splice(at, 0, id);
  });
  return out;
}
