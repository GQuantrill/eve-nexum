// Classic or new layout for settings (ui-streamline-design.md). One personal
// setting, synced; clean (stored as 'new') for everyone who hasn't chosen.
// Classic keeps the sidebar and Settings dialog as they were; clean groups
// every setting by what it changes.
import { useUserSetting } from '../hooks/useUserSetting';
import { NEW_PILOT_DAYS } from '../utils/tour';

export const UI_LAYOUT_KEY = 'nexum.ui.layout';
/** The one-time "settings have a new look, Classic is here" note was
 *  answered (or the pilot has used the switch, which says they know). */
export const LAYOUT_NOTE_KEY = 'nexum.ui.layoutNoteSeen';
export type UiLayout = 'classic' | 'new';

export function useUiLayout(): [UiLayout, (v: UiLayout) => void] {
  // Clean unless the pilot chose Classic.
  const [v, set] = useUserSetting<string>(UI_LAYOUT_KEY, 'new');
  return [v === 'classic' ? 'classic' : 'new', set];
}

/**
 * Whether this is a new pilot (an account first seen in the last few days
 * that hasn't taken the tour yet). Everyone starts on the clean layout; only
 * pilots who knew the classic one are told where to find it.
 */
export function isNewPilot(firstSeenAt: string | null | undefined, tourSeen: boolean, now = Date.now()): boolean {
  if (tourSeen || !firstSeenAt) return false;
  const at = Date.parse(firstSeenAt);
  if (!Number.isFinite(at)) return false;
  return now - at < NEW_PILOT_DAYS * 86_400_000;
}
