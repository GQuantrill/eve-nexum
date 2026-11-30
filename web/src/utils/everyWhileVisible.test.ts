import { describe, it, expect, vi, afterEach } from 'vitest';
import { everyWhileVisible } from './everyWhileVisible';

let state: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
afterEach(() => { vi.useRealTimers(); state = 'visible'; });

describe('everyWhileVisible', () => {
  it('skips ticks while hidden and catches up once when shown', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const stop = everyWhileVisible(fn, 1000);
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    state = 'hidden';
    vi.advanceTimersByTime(5000);
    expect(fn).toHaveBeenCalledTimes(1);
    state = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fn).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(5000);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
