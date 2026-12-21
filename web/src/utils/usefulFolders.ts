// The pilot's own folders of systems for the Useful Systems panel: a name, and
// systems each with an optional label ("Buy ammo here"). Kept in the synced
// user settings, so the shapes are checked on the way in.

export const FOLDERS_KEY = 'nexum.useful.folders';
export const MAX_FOLDERS = 12;
export const MAX_FOLDER_SYSTEMS = 30;
export const MAX_FOLDER_NAME = 40;
export const MAX_LABEL = 60;

export interface FolderSystem { id: number; name: string; label?: string }
export interface Folder { id: string; name: string; systems: FolderSystem[] }

/** The group id a folder has in the panel's order, open and hidden lists. */
export const folderGroup = (f: Pick<Folder, 'id'>) => `folder:${f.id}`;

/** A short id that fits the server's set-name rule ([a-z0-9:-], 40 long). */
export const newFolderId = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');

const clip = (s: unknown, max: number) => (typeof s === 'string' ? s.trim().slice(0, max) : '');

/** Stored folders, cleaned: good shapes only, no repeated folders or systems, within the caps. */
export function sanitiseFolders(raw: unknown): Folder[] {
  if (!Array.isArray(raw)) return [];
  const out: Folder[] = [];
  const seen = new Set<string>();
  for (const f of raw) {
    if (out.length >= MAX_FOLDERS) break;
    if (!f || typeof f !== 'object') continue;
    const { id, name, systems } = f as Partial<Folder>;
    if (typeof id !== 'string' || !/^[a-z0-9]{1,16}$/.test(id) || seen.has(id)) continue;
    const fname = clip(name, MAX_FOLDER_NAME);
    if (!fname) continue;
    seen.add(id);
    const ids = new Set<number>();
    const list: FolderSystem[] = [];
    for (const s of Array.isArray(systems) ? systems : []) {
      if (list.length >= MAX_FOLDER_SYSTEMS) break;
      if (!s || typeof s !== 'object') continue;
      const sid = (s as FolderSystem).id;
      const sname = clip((s as FolderSystem).name, 40);
      if (!Number.isInteger(sid) || sid <= 0 || !sname || ids.has(sid)) continue;
      ids.add(sid);
      const label = clip((s as FolderSystem).label, MAX_LABEL);
      list.push(label ? { id: sid, name: sname, label } : { id: sid, name: sname });
    }
    out.push({ id, name: fname, systems: list });
  }
  return out;
}

export function addFolder(folders: Folder[], name: string, id = newFolderId()): { folders: Folder[]; folder: Folder | null } {
  const fname = clip(name, MAX_FOLDER_NAME);
  if (!fname || folders.length >= MAX_FOLDERS) return { folders, folder: null };
  const folder: Folder = { id, name: fname, systems: [] };
  return { folders: [...folders, folder], folder };
}

export const renameFolder = (folders: Folder[], id: string, name: string): Folder[] => {
  const fname = clip(name, MAX_FOLDER_NAME);
  return fname ? folders.map((f) => (f.id === id ? { ...f, name: fname } : f)) : folders;
};

export const deleteFolder = (folders: Folder[], id: string): Folder[] => folders.filter((f) => f.id !== id);

/** Put systems in a folder. One already there keeps its place; a label given
 *  replaces its old one, and an empty label clears it. `full` when the cap
 *  left some out. */
export function addToFolder(
  folders: Folder[], id: string, systems: Array<{ id: number; name: string }>, label?: string,
): { folders: Folder[]; full: boolean } {
  let full = false;
  const next = folders.map((f) => {
    if (f.id !== id) return f;
    let list = f.systems;
    for (const s of systems) {
      const have = list.find((x) => x.id === s.id);
      if (have) {
        if (label !== undefined) list = list.map((x) => (x.id === s.id ? withLabel(x, label) : x));
      } else if (list.length >= MAX_FOLDER_SYSTEMS) {
        full = true;
      } else {
        list = [...list, withLabel({ id: s.id, name: s.name }, label ?? '')];
      }
    }
    return { ...f, systems: list };
  });
  return { folders: next, full };
}

function withLabel(s: FolderSystem, label: string): FolderSystem {
  const l = clip(label, MAX_LABEL);
  return l ? { id: s.id, name: s.name, label: l } : { id: s.id, name: s.name };
}

export const setFolderLabel = (folders: Folder[], id: string, systemId: number, label: string): Folder[] =>
  folders.map((f) => (f.id !== id ? f : { ...f, systems: f.systems.map((s) => (s.id === systemId ? withLabel(s, label) : s)) }));

export const removeFromFolder = (folders: Folder[], id: string, systemId: number): Folder[] =>
  folders.map((f) => (f.id !== id ? f : { ...f, systems: f.systems.filter((s) => s.id !== systemId) }));

/** The empire War HQs: where the Fractured Skies campaign items are handed in
 *  to each empire's item trader. Fixed systems, labelled with their empire. */
export const WAR_HQS: Array<{ id: number; name: string; empire: 'amarr' | 'caldari' | 'gallente' | 'minmatar' }> = [
  { id: 30002974, name: 'Mehatoor', empire: 'amarr' },
  { id: 30045324, name: 'Onnamon',  empire: 'caldari' },
  { id: 30003788, name: 'Intaki',   empire: 'gallente' },
  { id: 30002055, name: 'Amo',      empire: 'minmatar' },
];
