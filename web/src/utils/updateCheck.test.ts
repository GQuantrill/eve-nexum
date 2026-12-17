import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));
const show = vi.fn();
vi.mock('./toastStore', () => ({ toast: { show: (...a: unknown[]) => show(...a) } }));

describe('update check', () => {
  let replace: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    sessionStorage.clear();
    show.mockReset();
    replace = vi.fn();
    vi.stubGlobal('__BUILD_ID__', 'old');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ build: 'new' }) })));
    Object.defineProperty(window, 'location', {
      value: { href: 'https://nexum.test/#/map', replace, reload: vi.fn() }, writable: true,
    });
  });

  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('opening on a cached old build reloads it fresh, without asking', async () => {
    const { startUpdateCheck } = await import('./updateCheck');
    startUpdateCheck();
    await flush();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(String(replace.mock.calls[0][0])).toMatch(/[?&]fresh=/);
    expect(show).not.toHaveBeenCalled();
  });

  it('only tries that once, then offers the reload instead', async () => {
    sessionStorage.setItem('nexum.freshReload', '1');
    const { startUpdateCheck } = await import('./updateCheck');
    startUpdateCheck();
    await flush();
    expect(replace).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledTimes(1);
  });

  it('leaves an up-to-date page alone', async () => {
    vi.stubGlobal('__BUILD_ID__', 'new');
    const { startUpdateCheck } = await import('./updateCheck');
    startUpdateCheck();
    await flush();
    expect(replace).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });

  it('after the live connection comes back, offers a new build within seconds', async () => {
    vi.useFakeTimers();
    try {
      const { checkForUpdateAfterReconnect } = await import('./updateCheck');
      checkForUpdateAfterReconnect();
      expect(fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(show).toHaveBeenCalledTimes(1);
      expect(replace).not.toHaveBeenCalled(); // asks; never reloads mid-use
      await vi.advanceTimersByTimeAsync(120_000);
      expect(show).toHaveBeenCalledTimes(1); // offered once
    } finally {
      vi.useRealTimers();
    }
  });
});
