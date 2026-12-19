import { describe, it, expect } from 'vitest';
import { routeUrls, ROUTE_BATCH } from './useRoute';

describe('routeUrls', () => {
  it('keeps a small list in one request', () => {
    expect(routeUrls(1, '2,3', '&mode=shortest')).toEqual(['/api/route?from=1&to=2,3&mode=shortest']);
  });
  it('splits a big map into short addresses covering every target', () => {
    const ids = Array.from({ length: 1080 }, (_, i) => 30000433 + i);
    const urls = routeUrls(30004750, ids.join(','), '&mode=shortest&avoid=1,2');
    expect(urls).toHaveLength(Math.ceil(1080 / ROUTE_BATCH));
    for (const u of urls) {
      expect(u.length).toBeLessThan(6000);
      expect(u.endsWith('&mode=shortest&avoid=1,2')).toBe(true);
    }
    const sent = urls.flatMap((u) => new URL(u, 'http://x').searchParams.get('to')!.split(',').map(Number));
    expect(sent).toEqual(ids);
  });
});
