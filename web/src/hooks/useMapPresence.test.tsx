import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';

// Who's on the map (components/ui/SidebarLists.tsx) lists the server's
// presence roster. A pilot who hides their presence must never be in it, so
// this hook must never report them: only take them off.
const api = vi.fn<(path: string, init?: unknown) => Promise<unknown>>(() => Promise.resolve({}));
let hidden = false;

vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  api: (path: string, init?: unknown) => api(path, init),
}));
vi.mock('./useUserSetting', async (orig) => ({
  ...(await orig<typeof import('./useUserSetting')>()),
  useUserSetting: () => [hidden, vi.fn()],
}));
vi.mock('./useCharacterLocation', () => ({
  useCharacterLocation: () => ({ online: true, system: { eveSystemId: 31000001 } }),
}));
vi.mock('./useAccountLocations', () => ({ useAccountLocations: () => ({ byChar: new Map() }) }));
vi.mock('../utils/workerTimer', () => ({ setWorkerTimeout: () => 1, clearWorkerTimeout: () => {} }));

import { useMapStore } from '../store/mapStore';
import { useMapPresence } from './useMapPresence';

describe('useMapPresence', () => {
  beforeEach(() => {
    api.mockClear();
    useMapStore.setState({ activeMapId: 'map-1' });
  });

  it('reports where you are when not hidden', () => {
    hidden = false;
    renderHook(() => useMapPresence());
    expect(api).toHaveBeenCalledWith('/api/maps/map-1/presence', expect.objectContaining({ method: 'POST' }));
  });

  it('never reports a hidden pilot, and takes them off the map', () => {
    hidden = true;
    renderHook(() => useMapPresence());
    const methods = api.mock.calls.map((c) => (c[1] as { method?: string } | undefined)?.method);
    expect(methods).not.toContain('POST');
    expect(api).toHaveBeenCalledWith('/api/maps/map-1/presence', { method: 'DELETE' });
  });
});
