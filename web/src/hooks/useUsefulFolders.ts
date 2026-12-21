import { useMemo } from 'react';
import { useUserSetting } from './useUserSetting';
import { FOLDERS_KEY, sanitiseFolders, type Folder } from '../utils/usefulFolders';

/** The pilot's own Useful Systems folders (synced), cleaned, and a way to change them. */
export function useUsefulFolders(): [Folder[], (change: (folders: Folder[]) => Folder[]) => void] {
  const [raw, setRaw] = useUserSetting<Folder[]>(FOLDERS_KEY, []);
  const folders = useMemo(() => sanitiseFolders(raw), [raw]);
  return [folders, (change) => setRaw((prev) => change(sanitiseFolders(prev)))];
}
