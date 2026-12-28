import { isDesktop, desktopInvokeBytes } from '../desktop/bridge';
import { toast } from './toastStore';
import i18n from '../i18n';

/** What became of a file handed to saveFile. */
export interface SaveResult {
  /** False when the pilot cancelled the desktop app's save dialog. */
  saved: boolean;
  /** Where the desktop app wrote it (0.1.15 and later). */
  path?: string;
}

// Save a file the page made (map export, admin CSV, settings). In a browser
// that's a download link. In the desktop app it goes through the app's save
// dialog: the Linux webview never lets a blob: address into the window, so the
// link did nothing there. An older desktop app without that command (or any
// failure on its side) falls back to the link.
export async function saveFile(name: string, blob: Blob): Promise<SaveResult> {
  if (isDesktop()) {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      // A path (0.1.15+) or null; older apps answer true / false.
      const r = await desktopInvokeBytes<string | boolean | null>('save_file', bytes, { 'x-file-name': encodeURIComponent(name) });
      if (typeof r === 'string') return { saved: true, path: r };
      return { saved: r === true };
    } catch {
      // fall through to the link
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Some browsers read the address after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { saved: true };
}

/** Say where a saved file went: its full path from the desktop app, else its
 *  name (a browser puts it in the downloads folder and won't say which).
 *  Nothing when the save dialog was cancelled. */
export function toastSaved(name: string, r: SaveResult): void {
  if (!r.saved) return;
  toast.success(r.path ? i18n.t('saveFile.savedTo', { path: r.path })
    // A desktop app from before 0.1.15 doesn't say where.
    : isDesktop() ? i18n.t('saveFile.saved', { name })
    : i18n.t('saveFile.downloaded', { name }));
}
