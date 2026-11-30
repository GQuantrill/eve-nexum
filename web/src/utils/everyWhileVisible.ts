/**
 * Run `fn` every `ms` while the tab is visible. A hidden tab skips its ticks
 * (nobody is looking, and every open tab polling adds to the server's load);
 * when it is shown again and a tick was missed, `fn` runs straight away so
 * the pane isn't stale. Returns the cleanup.
 */
export function everyWhileVisible(fn: () => void, ms: number): () => void {
  let last = Date.now();
  let missed = false;
  const tick = () => {
    if (document.visibilityState === 'hidden') { missed = true; return; }
    missed = false;
    last = Date.now();
    fn();
  };
  const id = setInterval(tick, ms);
  const onVisible = () => {
    if (document.visibilityState === 'visible' && (missed || Date.now() - last >= ms)) tick();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
}
