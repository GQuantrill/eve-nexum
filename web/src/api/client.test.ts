import { describe, it, expect, vi, afterEach } from 'vitest';
import { api, setShareToken } from './client';

afterEach(() => { setShareToken(null); vi.unstubAllGlobals(); });

function stubFetch() {
  const f = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
    new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', f);
  return f;
}

describe('share mode', () => {
  it('sends the share token as a header, never in the URL', async () => {
    // A token in the query string ends up in proxy and access logs.
    const f = stubFetch();
    setShareToken('tok-123');
    await api('/api/maps/m1?x=1');
    const [url, init] = f.mock.calls[0];
    expect(url).not.toContain('tok-123');
    expect((init?.headers as Record<string, string>)['X-Share-Token']).toBe('tok-123');
  });

  it('sends no share header outside share mode', async () => {
    const f = stubFetch();
    await api('/api/maps/m1');
    expect((f.mock.calls[0][1]?.headers as Record<string, string>)['X-Share-Token']).toBeUndefined();
  });

  it('still refuses writes in share mode', async () => {
    stubFetch();
    setShareToken('tok-123');
    await expect(api('/api/maps/m1', { method: 'POST' })).rejects.toThrow(/share mode/);
  });
});
