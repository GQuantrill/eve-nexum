import { createContext, useContext } from 'react';

// Role tiers, low to high: readonly < edit < full < admin < alliance_admin.
export type Role = 'alliance_admin' | 'admin' | 'full' | 'edit' | 'contributor' | 'readonly';

/** True for corp admin OR alliance admin — every admin capability. */
export function isAdminRole(role: Role): boolean {
  return role === 'admin' || role === 'alliance_admin';
}
/** True only for the alliance admin tier. */
export function isAllianceAdminRole(role: Role): boolean {
  return role === 'alliance_admin';
}

// The canonical role order (highest tier first), for pickers and the roles
// explainer. `readonly` is the default for a new member.
export const ROLE_ORDER: Role[] = ['alliance_admin', 'admin', 'full', 'edit', 'contributor', 'readonly'];

/** Human display label for a role id: 'alliance_admin' -> 'Alliance admin'. */
export function formatRole(role: Role): string {
  const spaced = role.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export interface LastKnownSystem {
  id: number;
  name: string | null;
  systemClass: string | null;
  at: string | null;
}

// A character linked to the same account (owner), for the character switcher.
export interface AccountCharacter {
  id: number;                 // users.id
  characterId: number;        // EVE character id (for the portrait)
  characterName: string;
  role: Role;
  corpId: number | null;
  blocked: boolean;
  lastKnownSystemId: number | null;
  lastKnownSystemName: string | null;
  lastKnownSystemClass: string | null;
  active: boolean;
  /** ESI scope groups this character has granted in full. */
  scopeGroups?: string[];
}

export interface AuthUser {
  id: number;
  characterId: number;
  characterName: string;
  role: Role;
  corpMode: boolean;
  allianceMode: boolean;
  /** How logins choose ESI scopes: 'all' asks for everything, 'choice' shows the picker. */
  scopeMode?: 'all' | 'choice';
  /** ESI scope groups the signed-in character has granted in full. */
  scopeGroups?: string[];
  /** Account (human) this character belongs to; groups all linked alts. */
  ownerId: number | null;
  /** Every character linked to this account, for the switcher. */
  characters: AccountCharacter[];
  /** The account's characters share one set of settings. */
  shareSettings?: boolean;
  /** When the account's first character signed in (the welcome tour). */
  firstSeenAt?: string | null;
  /** Where the pilot was last seen (updated as they jump). null until first ESI poll. */
  lastKnownSystem: LastKnownSystem | null;
  compactMode: boolean;
  snapToGrid: boolean;
  showMinimap: boolean;
  uniformSize: boolean;
  showStatics: boolean;
  easyConnect: boolean;
  connectionThickness: string;
  routeMode: string;
  uiZoom: number;
  uiSettings: Record<string, unknown>;
  /** The org's starting configuration, applied only where the user has no value
   *  of their own. Settings only — the column-backed prefs above are seeded into
   *  the account when it is created, because an untouched NOT NULL column can't
   *  be told from a chosen one. */
  orgDefaults?: Record<string, unknown>;
  /** The org's colour theme, or null (utils/themes.ts setOrgTheme). */
  orgTheme?: unknown;
  panelOrder: string[];
  canViewReports: boolean;
  /** External read API (/api/v1) is switched off — the UI disables API-key creation. */
  externalApiDisabled?: boolean;
  /** Minutes idle before the lock screen (IDLE_LOCK_MINUTES); 0 = never. */
  idleLockMinutes?: number;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  /** Idle-lock: the session is still valid, the UI is just paused. */
  locked: boolean;
  lock: () => void;
  unlock: () => void;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

// Exported so AuthProvider (its own module, so this file stays free of
// components and Fast Refresh keeps working for both) can supply it.
export const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  locked: false,
  lock: () => {},
  unlock: () => {},
  logout: async () => {},
  refresh: async () => {},
});


export const useAuth = () => useContext(AuthContext);
