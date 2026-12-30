// Classic or new layout for settings (ui-streamline-design.md). One personal
// setting, synced. Classic keeps the sidebar and Settings dialog as they
// were; new groups every setting by what it changes.
import { useUserSetting } from '../hooks/useUserSetting';

export const UI_LAYOUT_KEY = 'nexum.ui.layout';
export type UiLayout = 'classic' | 'new';

export function useUiLayout(): [UiLayout, (v: UiLayout) => void] {
  const [v, set] = useUserSetting<string>(UI_LAYOUT_KEY, 'classic');
  return [v === 'new' ? 'new' : 'classic', set];
}
