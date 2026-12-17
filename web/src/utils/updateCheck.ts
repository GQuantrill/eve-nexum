import i18n from '../i18n';
import { toast } from './toastStore';
import { pendingCount, whenQueueEmpty } from '../store/pendingQueue';

// "A new version is available": tabs and installed-app windows stay open for
// days, running whatever build they loaded. Each build publishes its id as
// /version.json (see vite.config.ts); when that stops matching the id baked
// into this page, offer a reload. Never reloads by itself once in use -- that
// could throw away a half-typed note or a scan mid-paste.
//
// The one exception is the first check, as the page opens: a mismatch then
// means this page came out of a cache (the desktop app's Linux webview has
// been seen to reopen an old copy after an update), so nothing has been typed
// yet and it reloads straight away, bypassing the cache, once per session.

const CHECK_MS = 10 * 60_000;

let offered = false;

const FRESH_PARAM = 'fresh';
const FRESH_KEY = 'nexum.freshReload';

/** Reload around any cached copy of the page: a fresh query string makes the
 *  browser fetch it anew. The marker is removed again on load (dropFreshParam). */
function freshReload(): void {
  const u = new URL(window.location.href);
  u.searchParams.set(FRESH_PARAM, Date.now().toString(36));
  window.location.replace(u.toString());
}

/** Tidy the address after a fresh reload, so it isn't bookmarked or shared. */
export function dropFreshParam(): void {
  const u = new URL(window.location.href);
  if (!u.searchParams.has(FRESH_PARAM)) return;
  u.searchParams.delete(FRESH_PARAM);
  window.history.replaceState(window.history.state, '', u.toString());
}

/** The opening check found an old build: reload it fresh, once per session. */
function reloadStaleOpen(): boolean {
  try {
    if (sessionStorage.getItem(FRESH_KEY)) return false;
    sessionStorage.setItem(FRESH_KEY, '1');
  } catch {
    return false;
  }
  freshReload();
  return true;
}

async function check(atOpen = false): Promise<void> {
  if (offered || typeof __BUILD_ID__ === 'undefined') return;
  let build: unknown;
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return;
    build = ((await res.json()) as { build?: unknown }).build;
  } catch {
    return; // offline, or the dev server answering with HTML
  }
  if (typeof build !== 'string' || build === __BUILD_ID__) return;
  if (atOpen && pendingCount() === 0 && reloadStaleOpen()) return;
  offered = true;
  toast.show(i18n.t('update.available'), {
    kind: 'info', sticky: true, dedupeKey: 'app-update',
    actions: [{ label: i18n.t('update.reload'), onClick: () => { void reloadWhenSaved(); } }],
  });
}

// Reload only once every map edit still waiting for the server has saved --
// edits made while a deploy restarted it are often still queued when the
// "new version" offer appears, and reloading then would throw them away.
async function reloadWhenSaved(): Promise<void> {
  if (pendingCount() > 0) {
    toast.show(i18n.t('update.saving'), { kind: 'info', sticky: true, dedupeKey: 'app-update-saving' });
    await whenQueueEmpty();
  }
  freshReload();
}

// The map's live connection came back after dropping: usually the server
// restarting for a deploy. The new page build may land a little before or
// after the server does, so look a few times over the next couple of
// minutes rather than waiting for the 10-minute check.
const RECONNECT_CHECKS_MS = [5_000, 45_000, 120_000];
let reconnectTimers: ReturnType<typeof setTimeout>[] = [];

export function checkForUpdateAfterReconnect(): void {
  if (offered) return;
  for (const t of reconnectTimers) clearTimeout(t);
  reconnectTimers = RECONNECT_CHECKS_MS.map((ms) => setTimeout(() => { void check(); }, ms));
}

export function startUpdateCheck(): void {
  dropFreshParam();
  void check(true);
  setInterval(() => { void check(); }, CHECK_MS);
  // Coming back to the tab is the natural moment: the pilot is looking.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
}
