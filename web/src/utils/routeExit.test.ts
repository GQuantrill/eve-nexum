import { describe, it, expect } from 'vitest';
import { routeExit } from './routeExit';
import type { RoutePathNode } from '../hooks/useRoute';

const n = (id: number, via?: RoutePathNode['via']): RoutePathNode =>
  ({ id, name: `S${id}`, security: 0.5, kspace: true, via });

describe('routeExit', () => {
  it('is the system the last wormhole hop lands in', () => {
    const path = [n(1), n(2, { kind: 'wormhole' }), n(3, { kind: 'wormhole' }), n(4), n(5)];
    expect(routeExit(path)?.id).toBe(3);
  });
  it('counts Thera and Turnur but not jump bridges', () => {
    expect(routeExit([n(1), n(2, { kind: 'thera' }), n(3, { kind: 'ansiblex' })])?.id).toBe(2);
    expect(routeExit([n(1), n(2, { kind: 'turnur' })])?.id).toBe(2);
  });
  it('is null for a route with no wormhole', () => {
    expect(routeExit([n(1), n(2), n(3, { kind: 'ansiblex' })])).toBeNull();
    expect(routeExit([n(1)])).toBeNull();
  });
});
