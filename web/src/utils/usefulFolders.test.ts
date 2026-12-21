import { describe, expect, it } from 'vitest';
import {
  addFolder, addToFolder, deleteFolder, folderGroup, MAX_FOLDER_SYSTEMS, MAX_FOLDERS, newFolderId,
  removeFromFolder, renameFolder, sanitiseFolders, setFolderLabel, type Folder,
} from './usefulFolders';

const jita = { id: 30000142, name: 'Jita' };
const amarr = { id: 30002187, name: 'Amarr' };

describe('usefulFolders', () => {
  it('cleans stored folders', () => {
    expect(sanitiseFolders(null)).toEqual([]);
    expect(sanitiseFolders([
      { id: 'a1', name: '  Trade  ', systems: [jita, { ...jita, label: 'dup' }, { id: -1, name: 'x' }, { ...amarr, label: ' buy ' }] },
      { id: 'a1', name: 'again', systems: [] },
      { id: 'BAD!', name: 'x', systems: [] },
      { id: 'b2', name: '   ', systems: [] },
      'junk',
    ])).toEqual([{ id: 'a1', name: 'Trade', systems: [jita, { ...amarr, label: 'buy' }] }]);
  });

  it('caps folders and systems', () => {
    const many = Array.from({ length: MAX_FOLDERS + 3 }, (_, i) => ({ id: `f${i}`, name: `F${i}`, systems: [] }));
    expect(sanitiseFolders(many)).toHaveLength(MAX_FOLDERS);
    expect(addFolder(sanitiseFolders(many), 'one more').folder).toBeNull();
    const big = Array.from({ length: MAX_FOLDER_SYSTEMS + 2 }, (_, i) => ({ id: i + 1, name: `S${i}` }));
    const { folders, full } = addToFolder([{ id: 'a', name: 'A', systems: [] }], 'a', big);
    expect(full).toBe(true);
    expect(folders[0].systems).toHaveLength(MAX_FOLDER_SYSTEMS);
  });

  it('adds, labels, renames, removes and deletes', () => {
    let fs: Folder[] = [];
    const made = addFolder(fs, ' HQs ', 'abc');
    fs = made.folders;
    expect(made.folder).toEqual({ id: 'abc', name: 'HQs', systems: [] });
    expect(folderGroup(made.folder!)).toBe('folder:abc');
    fs = addToFolder(fs, 'abc', [jita], 'Sell here').folders;
    fs = addToFolder(fs, 'abc', [jita, amarr]).folders; // no label: Jita keeps its
    expect(fs[0].systems).toEqual([{ ...jita, label: 'Sell here' }, amarr]);
    fs = addToFolder(fs, 'abc', [jita], '').folders; // an empty label clears it
    expect(fs[0].systems[0]).toEqual(jita);
    fs = setFolderLabel(fs, 'abc', amarr.id, 'Buy');
    expect(fs[0].systems[1]).toEqual({ ...amarr, label: 'Buy' });
    fs = renameFolder(fs, 'abc', 'War');
    expect(renameFolder(fs, 'abc', '  ')[0].name).toBe('War');
    fs = removeFromFolder(fs, 'abc', jita.id);
    expect(fs[0].systems).toEqual([{ ...amarr, label: 'Buy' }]);
    expect(deleteFolder(fs, 'abc')).toEqual([]);
  });

  it('makes ids the server accepts as set names', () => {
    for (let i = 0; i < 50; i++) expect(`folder:${newFolderId()}`).toMatch(/^[a-z0-9:-]{1,40}$/);
  });
});
