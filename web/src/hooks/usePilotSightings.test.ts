import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const api = vi.fn(async (url: string) => (url ? [{ characterId: 7 }] : []));
vi.mock('../api/client', () => ({ api: (url: string) => api(url) }));

import { usePilotSightings, NO_SIGHTINGS, sightingsUrl } from './usePilotSightings';

describe('usePilotSightings', () => {
  it('returns the same empty array every render when no pilots are asked for', () => {
    // A fresh [] each render re-built the map's heatmap / sightings contexts
    // and re-rendered every system node on each hover.
    const { result, rerender } = renderHook(() => usePilotSightings([], 'm1'));
    const first = result.current;
    rerender();
    expect(first).toBe(NO_SIGHTINGS);
    expect(result.current).toBe(first);
  });

  it('shares one request between callers asking for the same pilots', async () => {
    api.mockClear();
    const a = renderHook(() => usePilotSightings([2, 1, 2], 'm1'));
    const b = renderHook(() => usePilotSightings([1, 2], 'm1'));
    await waitFor(() => expect(a.result.current).not.toBeNull());
    expect(b.result.current).toBe(a.result.current);
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith(sightingsUrl([1, 2], 'm1'));
  });
});
