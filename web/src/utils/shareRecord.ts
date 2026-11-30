/**
 * Structural sharing for the store's per-system indexes. The bulk setters are
 * handed a freshly built record on every rebuild, so every system got a new
 * array or object and every node's selector saw a change: moving one system
 * re-rendered all of them. This keeps each entry whose contents are unchanged,
 * and returns `prev` itself when nothing changed at all, so the setter can skip
 * the update. Entries are small (a few strings or sigs), so comparing them as
 * JSON is cheap next to a re-render.
 */
export function shareRecord<T>(prev: Record<string, T>, next: Record<string, T>): Record<string, T> {
  let same = Object.keys(prev).length === Object.keys(next).length;
  const out: Record<string, T> = {};
  for (const k in next) {
    const p = prev[k];
    const n = next[k];
    if (p !== undefined && (p === n || JSON.stringify(p) === JSON.stringify(n))) {
      out[k] = p;
    } else {
      out[k] = n;
      same = false;
    }
  }
  return same ? prev : out;
}
