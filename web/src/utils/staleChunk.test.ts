import { describe, it, expect, vi, beforeEach } from 'vitest';
import { retryStale, reloadForStaleBuild } from './staleChunk';

describe('stale build reload', () => {
  let reload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    sessionStorage.clear();
    reload = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, reload }, writable: true });
  });

  it('reloads once when a lazy page is missing, then lets a repeat failure through', async () => {
    const fail = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
    let settled = false;
    void retryStale(fail)().then(() => { settled = true; }, () => { settled = true; });
    await new Promise((r) => setTimeout(r, 0));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    await expect(retryStale(fail)()).rejects.toThrow('Failed to fetch');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('passes a successful load straight through', async () => {
    await expect(retryStale(() => Promise.resolve(42))()).resolves.toBe(42);
    expect(reload).not.toHaveBeenCalled();
  });

  it('tries again after a minute', () => {
    sessionStorage.setItem('nexum.staleChunkReload', String(Date.now() - 61_000));
    expect(reloadForStaleBuild()).toBe(true);
  });
});
