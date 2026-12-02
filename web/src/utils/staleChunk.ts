// A tab opened before a deploy still runs the old build, whose lazily loaded
// pieces (Reports, the d-scan page, a language) were replaced by the deploy:
// asking for one fails with "Failed to fetch dynamically imported module".
// The fix is the reload the update toast offers anyway, so when it's the
// page being opened that's missing, reload once -- the hash route keeps the
// pilot on the page they asked for. A second failure within a minute is a
// real outage, not a stale tab, and is left to the error screen.

const KEY = 'nexum.staleChunkReload';
const WINDOW_MS = 60_000;

/** Reload for a stale build, unless one was just tried. True if reloading. */
export function reloadForStaleBuild(): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < WINDOW_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false; // no storage: can't guard against a loop, so don't start one
  }
  window.location.reload();
  return true;
}

/** Wrap a lazy route's import: a missing chunk reloads the page instead of
 *  throwing to the error screen. */
export function retryStale<T>(load: () => Promise<T>): () => Promise<T> {
  return () => load().catch((err: unknown) => {
    // Never settles: the page is going away.
    if (reloadForStaleBuild()) return new Promise<T>(() => {});
    throw err;
  });
}
