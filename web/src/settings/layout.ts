// Classic or new layout for settings (ui-streamline-design.md). One personal
// setting, synced. Classic keeps the sidebar and Settings dialog as they
// were; new groups every setting by what it changes.
import { useUserSetting } from '../hooks/useUserSetting';
import { NEW_PILOT_DAYS } from '../utils/tour';

export const UI_LAYOUT_KEY = 'nexum.ui.layout';
/** The one-time "try the new layout" note was answered (or the pilot has
 *  used the switch, which says they know). */
export const LAYOUT_NOTE_KEY = 'nexum.ui.layoutNoteSeen';
export type UiLayout = 'classic' | 'new';

export function useUiLayout(): [UiLayout, (v: UiLayout) => void] {
  const [v, set] = useUserSetting<string>(UI_LAYOUT_KEY, 'classic');
  return [v === 'new' ? 'new' : 'classic', set];
}

/**
 * The layout for a pilot who has never chosen one: new for a new pilot (an
 * account first seen in the last few days that hasn't taken the tour on the
 * classic layout), classic for everyone else, who then get the note.
 */
export function defaultLayoutFor(firstSeenAt: string | null | undefined, tourSeen: boolean, now = Date.now()): UiLayout {
  if (tourSeen || !firstSeenAt) return 'classic';
  const at = Date.parse(firstSeenAt);
  if (!Number.isFinite(at)) return 'classic';
  return now - at < NEW_PILOT_DAYS * 86_400_000 ? 'new' : 'classic';
}
