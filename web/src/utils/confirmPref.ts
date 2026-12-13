import { readUserSetting, writeUserSetting } from '../hooks/useUserSetting';

// "Don't show this again" on the app's confirmations, and where it's kept.
// All synced settings (users.ui_settings), so a choice follows the pilot to
// every device, and all switched back on in one place: Map Controls >
// Confirmations in the sidebar.

/** The shared "don't ask again" on destructive confirmations (deleting sigs,
 *  anomalies, structures, orphaned systems). True = don't ask. Was kept in
 *  this browser alone; a value from then is picked up and synced on the next
 *  sign-in (useUserSetting uploads nexum.* keys the server doesn't have). */
export const SKIP_CONFIRM_KEY = 'nexum.skipDeleteConfirm';

/** Has the user ticked "don't ask again" on destructive confirmations? */
export function shouldSkipConfirm(): boolean {
  const v = readUserSetting<unknown>(SKIP_CONFIRM_KEY, false);
  return v === true || v === 'true';
}

export function setSkipConfirm(skip: boolean): void {
  writeUserSetting(SKIP_CONFIRM_KEY, skip);
}

/** Ask before Delete / Backspace removes systems from the map. Separate from
 *  the shared skip above: a stray key is the accident this guards against, so
 *  an earlier "don't ask again" on another confirm doesn't switch it off. */
export const CONFIRM_KEY_DELETE_KEY = 'nexum.map.confirmKeyDelete';

/** Ask before pasting a scan that shares no signature with the system it's
 *  going into (SignaturePane, utils/sigPasteUndo). True = ask. */
export const CONFIRM_SIG_MISMATCH_KEY = 'nexum.sigPane.confirmMismatch';
