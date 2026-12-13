import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const api = vi.fn();
vi.mock('../api/client', () => ({ api: (...a: unknown[]) => api(...a) }));

const { enqueue, flushQueue, pendingCount, whenQueueEmpty, clearQueue } = await import('./pendingQueue');

const status = (s: number) => Object.assign(new Error(`HTTP ${s}`), { status: s });

describe('pending write queue', () => {
  beforeEach(() => { vi.useFakeTimers(); api.mockReset(); clearQueue(); });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps a write through a long outage (a deploy) and saves it once the server is back', async () => {
    let down = true;
    api.mockImplementation(() => down ? Promise.reject(status(502)) : Promise.resolve({}));
    enqueue('addSystem:J123', '/api/x', 'POST', '{}');

    // Well past the old ~17s give-up point.
    for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(3000);
    expect(pendingCount()).toBe(1);

    down = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(pendingCount()).toBe(0);
  });

  it('treats a network failure the same way', async () => {
    api.mockRejectedValue(new TypeError('Failed to fetch'));
    enqueue('addConnection:1', '/api/x', 'POST', '{}');
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(3000);
    expect(pendingCount()).toBe(1);
  });

  it('still gives up on a write the server keeps refusing', async () => {
    api.mockRejectedValue(status(409));
    enqueue('addConnection:1', '/api/x', 'POST', '{}');
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(8000);
    expect(pendingCount()).toBe(0);
    expect(api).toHaveBeenCalledTimes(5);
  });

  it('lets a reload wait until everything is saved', async () => {
    let down = true;
    api.mockImplementation(() => down ? Promise.reject(status(503)) : Promise.resolve({}));
    enqueue('addSystem:J123', '/api/x', 'POST', '{}');
    let done = false;
    void whenQueueEmpty().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(done).toBe(false);
    down = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(done).toBe(true);
  });

  it('resolves at once when nothing is waiting', async () => {
    await expect(whenQueueEmpty()).resolves.toBeUndefined();
    await flushQueue();
  });
});
