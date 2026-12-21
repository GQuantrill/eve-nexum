import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { toast } from '../../utils/toastStore';
import { XIcon } from '../../icons';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import { useUsefulFolders } from '../../hooks/useUsefulFolders';
import {
  addFolder, addToFolder, MAX_FOLDER_NAME, MAX_FOLDER_SYSTEMS, MAX_FOLDERS, MAX_LABEL,
} from '../../utils/usefulFolders';
import { SystemSearchSelect } from './SystemSearchSelect';

interface Props {
  /** The systems to add (from the map); none means pick one here. */
  systems?: Array<{ id: number; name: string }>;
  /** The folder to add to; null makes a new one, named here. */
  folderId: string | null;
  onClose: () => void;
}

// Add systems to one of the pilot's own Useful Systems folders, each with an
// optional label. A label is asked for only when one system is added.
export function FolderAddModal({ systems, folderId, onClose }: Props) {
  const { t } = useTranslation();
  useEscapeClose(onClose);
  const [folders, setFolders] = useUsefulFolders();
  const folder = folderId ? folders.find((f) => f.id === folderId) : undefined;
  const given = systems ?? [];
  const one = given.length === 1 ? given[0] : undefined;

  // The first box gets the focus, a frame late so a closing right-click menu
  // doesn't take it back.
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => formRef.current?.querySelector('input')?.focus());
    return () => cancelAnimationFrame(id);
  }, []);

  const [folderName, setFolderName] = useState('');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<{ id: number; name: string } | null>(null);
  const [label, setLabel] = useState(() => (one && folder?.systems.find((s) => s.id === one.id)?.label) || '');

  const adding = systems ? given : picked && picked.name === query.trim() ? [picked] : [];
  const showLabel = !systems || given.length === 1;
  const ready = adding.length > 0 && (folderId !== null || folderName.trim().length > 0);

  // One system already in the folder: this edits its label.
  const editing = !!one && !!folder?.systems.some((s) => s.id === one.id);
  const title = folderId === null ? t('useful.newFolder')
    : editing ? t('useful.editLabel')
    : t('useful.addToFolderTitle', { folder: folder?.name ?? '' });

  const submit = () => {
    if (!ready) return;
    let id = folderId;
    let list = folders;
    if (id === null) {
      if (folders.length >= MAX_FOLDERS) { toast.error(t('useful.foldersFull', { n: MAX_FOLDERS })); return; }
      const made = addFolder(list, folderName);
      if (!made.folder) return;
      list = made.folders;
      id = made.folder.id;
    }
    const r = addToFolder(list, id, adding, showLabel ? label : undefined);
    if (r.full) toast.error(t('useful.folderFull', { n: MAX_FOLDER_SYSTEMS }));
    setFolders(() => r.folders);
    onClose();
  };

  return createPortal(
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal confirm-modal" role="dialog" aria-modal="true">
        <div className="modal__header">
          <h2 className="modal__title">{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('actions.close')}>
            <XIcon size={16} weight="bold" />
          </button>
        </div>
        <form ref={formRef} className="modal__body" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {folderId === null && (
            <label className="field">
              <span>{t('useful.folderName')}</span>
              <input type="text" value={folderName} maxLength={MAX_FOLDER_NAME}
                placeholder={t('useful.folderNamePlaceholder')}
                onChange={(e) => setFolderName(e.target.value)} />
            </label>
          )}
          {systems ? (
            <p className="confirm-modal__message">{given.map((s) => s.name).join(', ')}</p>
          ) : (
            <label className="field">
              <span>{t('useful.system')}</span>
              <SystemSearchSelect
                value={query}
                onChange={(v) => setQuery(v)}
                onPick={(r) => setPicked({ id: r.id, name: r.name })}
                placeholder={t('useful.systemPlaceholder')}
                aria-invalid={query.trim().length > 0 && adding.length === 0}
              />
            </label>
          )}
          {showLabel && (
            <label className="field">
              <span>{t('useful.label')}</span>
              <input type="text" value={label} maxLength={MAX_LABEL}
                placeholder={t('useful.labelPlaceholder')}
                onChange={(e) => setLabel(e.target.value)} />
            </label>
          )}
          {!systems && query.trim().length > 0 && adding.length === 0 && (
            <p className="map-sidebar__hint">{t('useful.pickSystem')}</p>
          )}
          <div className="modal__actions">
            <button type="button" className="btn btn--ghost" onClick={onClose}>{t('actions.cancel')}</button>
            <button type="submit" className="btn btn--primary" disabled={!ready}>{editing ? t('actions.save') : t('useful.add')}</button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
