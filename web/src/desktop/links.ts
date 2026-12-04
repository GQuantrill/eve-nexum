// Outside links in the desktop app. A link that opens a new window (Help,
// zKillboard, Dotlan, killmails) used to rely on each platform's webview
// passing the new window to the app, and on Linux that went nowhere. Inside
// the app the page now hands them to the app itself, which opens the system
// browser. An app from before the open_external command falls back to the
// old way. Nothing here runs in a browser.
import { isDesktop, desktopInvoke } from './bridge';

/** The http(s) address a click should send to the browser, or null. */
export function outsideLink(a: HTMLAnchorElement, here: string): string | null {
  if (a.hasAttribute('download')) return null;
  let url: URL;
  try { url = new URL(a.getAttribute('href') ?? '', here); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const newWindow = a.target === '_blank';
  const elsewhere = url.origin !== new URL(here).origin;
  return newWindow || elsewhere ? url.href : null;
}

/** Open a web address in the system browser (desktop) or a new tab. */
export function openOutside(url: string): void {
  if (!isDesktop()) { window.open(url, '_blank', 'noopener,noreferrer'); return; }
  desktopInvoke('open_external', { url }).catch(() => { window.open(url, '_blank', 'noopener,noreferrer'); });
}

/** Desktop only: send outside link clicks to the system browser. */
export function startOutsideLinks(): void {
  if (!isDesktop()) return;
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = (e.target as Element | null)?.closest?.('a[href]');
    if (!(a instanceof HTMLAnchorElement)) return;
    const url = outsideLink(a, location.href);
    if (!url) return;
    e.preventDefault();
    openOutside(url);
  });
}
