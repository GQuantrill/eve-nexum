// Who may change what, for the setting pieces and both layouts. These mirror
// the server's checks (routes/maps.ts); the UI only hides or locks what the
// server would refuse anyway.
import { useMapStore } from '../store/mapStore';
import { useAuth, isAdminRole, isAllianceAdminRole, type Role } from '../context/AuthContext';
import { useIsMapOwner } from '../hooks/useIsMapOwner';

// Share permissions mirror the server's requireShareAdmin: alliance maps are
// alliance-admin-only, corp maps admin-only, personal maps owner-only. A
// personal map can now reach the user via a map_shares grant (sharedWithMe =
// true), in which case they're a recipient — not the owner — and must not see
// the share controls. Governs BOTH the public share-link and the per-entity
// share-grant sections, exactly as requireShareAdmin gates both server-side.
export function canShareThisMap(
  user: { role?: Role } | null | undefined,
  isCorpMap: boolean,
  isAllianceMap: boolean,
  isMapOwner: boolean,
): boolean {
  if (!user) return false;
  const role = user.role ?? 'readonly';
  if (isAllianceMap) return isAllianceAdminRole(role);
  if (isCorpMap) return isAdminRole(role);
  return isMapOwner;
}

// The map's shared settings (bookmark formats, chain numbers, colours, gate
// expiry, old signatures), as the server's PATCH /maps checks them: on a corp
// or alliance map Full or the admin tier, whatever else; otherwise the owner
// (a pilot the map is shared with is not). The org check comes first because
// every member of a corp map counts as an owner (useIsMapOwner).
export function canEditMapBookmark(
  map: { isCorpMap?: boolean; isAllianceMap?: boolean },
  role: Role,
  isMapOwner: boolean,
): boolean {
  if (map.isAllianceMap) return role === 'full' || isAllianceAdminRole(role);
  if (map.isCorpMap) return role === 'full' || isAdminRole(role);
  return isMapOwner;
}

/** Read-only members of a corp map don't get the layout and topology tools
 *  (on their own personal map a read-only user still owns the layout). */
export function useHideTopologyTools(): boolean {
  const { user } = useAuth();
  const isCorpMap = useMapStore((s) => !!s.map.isCorpMap);
  return user?.role === 'readonly' && isCorpMap;
}

/** What this pilot may do on the open map. */
export function useMapAccess() {
  const { user } = useAuth();
  const isCorpMap = useMapStore((s) => !!s.map.isCorpMap);
  const isAllianceMap = useMapStore((s) => !!s.map.isAllianceMap);
  const isMapOwner = useIsMapOwner();
  const canShare = canShareThisMap(user, isCorpMap, isAllianceMap, isMapOwner);
  return {
    isCorpMap, isAllianceMap, isOrgMap: isCorpMap || isAllianceMap, isMapOwner,
    /** Map colours, layout, bookmark formats, gate expiry, old signatures. */
    canEditMapSettings: canEditMapBookmark({ isCorpMap, isAllianceMap }, user?.role ?? 'readonly', isMapOwner),
    /** Live broadcast, share grants, audit log. */
    canShare,
    hideTopologyTools: user?.role === 'readonly' && isCorpMap,
  };
}
