import { describe, it, expect, vi } from 'vitest';
import { loadStars, starOf } from './starPositions';

describe('loading star map spots for a map', () => {
  it('asks once per system, in one batch, and remembers the answers', async () => {
    const fetcher = vi.fn<(url: string) => Promise<Record<string, { x: number; y: number }>>>(async () => ({ '30000142': { x: 1, y: 2 } }));
    await loadStars([30000142, 30000144, null, 30000142], fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe('/api/systems/stars?ids=30000142,30000144');
    expect(starOf(30000142)).toEqual({ x: 1, y: 2 });
    // Not asked again, found or not.
    await loadStars([30000142, 30000144], fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('splits big maps into batches', async () => {
    const fetcher = vi.fn(async () => ({}));
    await loadStars(Array.from({ length: 650 }, (_, i) => 30100000 + i), fetcher);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('tries again next time after a failure', async () => {
    const fail = vi.fn(async () => { throw new Error('down'); });
    await loadStars([30200001], fail);
    const ok = vi.fn(async () => ({ '30200001': { x: 5, y: 5 } }));
    await loadStars([30200001], ok);
    expect(ok).toHaveBeenCalledTimes(1);
    expect(starOf(30200001)).toEqual({ x: 5, y: 5 });
  });
});
