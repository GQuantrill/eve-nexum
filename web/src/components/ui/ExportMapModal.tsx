import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { XIcon } from '../../icons';
import { api } from '../../api/client';
import { toast } from '../../utils/toastStore';
import { saveFile, toastSaved } from '../../utils/saveFile';
import { useEscapeClose } from '../../hooks/useEscapeClose';

const PARTS = ['signatures', 'anomalies', 'structures', 'notes', 'drawings'] as const;
type Part = typeof PARTS[number];

/**
 * Export the map as a nexum map file, picking what goes in beside the systems
 * and links (like Merge maps). GET /api/maps/:id/export?include=...
 */
export function ExportMapModal({ mapId, mapName, onClose }: { mapId: string; mapName: string; onClose: () => void }) {
  const { t } = useTranslation();
  useEscapeClose(onClose);
  const [picked, setPicked] = useState<Record<Part, boolean>>(
    { signatures: true, anomalies: true, structures: true, notes: true, drawings: true });
  const [busy, setBusy] = useState(false);

  async function doExport() {
    setBusy(true);
    try {
      const include = PARTS.filter((p) => picked[p]).join(',');
      const backup = await api<unknown>(`/api/maps/${mapId}/export?include=${encodeURIComponent(include)}`);
      const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
      const name = `${mapName.replace(/[^a-z0-9]/gi, '_')}.json`;
      toastSaved(name, await saveFile(name, blob));
      onClose();
    } catch (err) {
      toast.error(t('mapSidebar.exportFailed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal__header">
          <h2 className="modal__title">{t('exportMap.title')}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('actions.close')}>
            <XIcon size={16} weight="bold" />
          </button>
        </div>
        <div className="modal__body">
          <div className="field">
            <span>{t('exportMap.include')}</span>
            {PARTS.map((p) => (
              <label key={p} className="map-sidebar__row map-sidebar__toggle-row">
                <span className="map-sidebar__label">{t(`exportMap.parts.${p}`)}</span>
                <input type="checkbox" className="map-sidebar__toggle-input"
                  checked={picked[p]} onChange={(e) => setPicked((v) => ({ ...v, [p]: e.target.checked }))} />
              </label>
            ))}
          </div>
          <div className="map-sidebar__hint">{t('exportMap.hint')}</div>
          <div className="modal__actions">
            <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
              {t('actions.cancel')}
            </button>
            <button type="button" className="btn btn--primary" onClick={doExport} disabled={busy}>
              {busy ? t('exportMap.exporting') : t('exportMap.submit')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
