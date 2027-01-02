import type { RoutePathNode } from '../hooks/useRoute';

// The system a route comes out of the chain at: the one the LAST wormhole hop
// (a mapped hole, Thera or Turnur) lands in. Stargates and jump bridges after
// it are ordinary travel. Null when the route uses no wormhole at all.
export function routeExit(path: readonly RoutePathNode[]): RoutePathNode | null {
  for (let i = path.length - 1; i > 0; i--) {
    const kind = path[i].via?.kind;
    if (kind && kind !== 'ansiblex') return path[i];
  }
  return null;
}
