import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { toast } from '../../utils/toastStore';
import { europeanDate } from '../../i18n/format';
import {
  exportSettings, importSettings, parseSettingsFile, settingsCount, MAX_FILE_BYTES, type SettingsFile,
} from '../../utils/settingsTransfer';

// Settings > Display: all of this pilot's settings as a file, to take to
// another nexum (or keep). A file picked to import says what it holds before
// anything changes.
export function SettingsTransfer() {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<SettingsFile | null>(null);
  const [busy, setBusy] = useState(false);

  const doExport = () => {
    setBusy(true);
    exportSettings()
      .then(() => toast.info(t('settingsTransfer.exported')))
      .catch(() => toast.error(t('settingsTransfer.exportFailed')))
      .finally(() => setBusy(false));
  };

  const pick = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { toast.error(t('settingsTransfer.bad')); return; }
    file.text().then((text) => {
      const f = parseSettingsFile(text);
      if (!f || settingsCount(f) === 0) { toast.error(t('settingsTransfer.bad')); return; }
      setPicked(f);
    }, () => toast.error(t('settingsTransfer.bad')));
  };

  const doImport = () => {
    if (!picked) return;
    setBusy(true);
    importSettings(picked)
      .then(() => { toast.success(t('settingsTransfer.imported')); setPicked(null); })
      .catch((err) => toast.error(err instanceof ApiError && err.code === 'settings_too_large'
        ? t('settingsTransfer.tooLarge') : t('settingsTransfer.importFailed')))
      .finally(() => setBusy(false));
  };

  const when = picked?.exportedAt && !Number.isNaN(Date.parse(picked.exportedAt))
    ? europeanDate(new Date(picked.exportedAt)) : null;

  return (
    <div className="map-sidebar__field appearance-code">
      <span className="map-sidebar__label">{t('settingsTransfer.title')}</span>
      <p className="map-sidebar__help">{t('settingsTransfer.hint')}</p>
      <div className="appearance-code__actions appearance-code__actions--start">
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={doExport}>
          {t('settingsTransfer.export')}
        </button>
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => fileRef.current?.click()}>
          {t('settingsTransfer.import')}
        </button>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden
          onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      {picked && (
        <div className="appearance-code__preview">
          <p className="map-sidebar__help">
            {when
              ? t('settingsTransfer.confirmDated', { count: settingsCount(picked), date: when })
              : t('settingsTransfer.confirm', { count: settingsCount(picked) })}
          </p>
          <div className="appearance-code__actions">
            <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => setPicked(null)}>
              {t('actions.cancel')}
            </button>
            <button type="button" className="btn btn--primary" disabled={busy} onClick={doImport}>
              {t('settingsTransfer.apply')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
