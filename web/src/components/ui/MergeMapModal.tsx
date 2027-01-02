import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { XIcon } from '../../icons';
import { api } from '../../api/client';
import { useMapStore, type MapListItem } from '../../store/mapStore';
import { useAuth, isAdminRole } from '../../context/AuthContext';
import { toast } from '../../utils/toastStore';
import { Select } from './Select';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import { mergeFilePayload, MERGE_FILE_FORMAT_NAMES, type MergeFilePayload } from '../../utils/mergeFile';

interface MergeResult {
  added:   { systems: number; connections: number; signatures: number; structures: number };
  updated: { signatures: number; structures: number; systemNotes: number };
}

// The server reads a file up to 8 MB (a full nexum backup).
const MAX_FILE = 8 * 1024 * 1024;

// Roles that can write to a corp map (and therefore use one as a destination).
const CORP_WRITE_ROLES = new Set(['edit', 'full', 'admin', 'alliance_admin']);

function mapLabel(t: TFunction, m: MapListItem): string {
  const kind = m.isCorpMap ? t('merge.corp') : t('merge.solo');
  return m.ownerName ? `${m.name} — ${kind} · ${m.ownerName}` : `${m.name} — ${kind}`;
}

export function MergeMapModal({ onClose }: { onClose: () => void }) {
  useEscapeClose(onClose);
  const { t } = useTranslation();
  const maps        = useMapStore((s) => s.maps);
  const activeMapId = useMapStore((s) => s.activeMapId);
  const switchMap   = useMapStore((s) => s.switchMap);
  const loadMaps    = useMapStore((s) => s.loadMaps);
  const requestFitView = useMapStore((s) => s.requestFitView);
  const { user }    = useAuth();
  const role    = user?.role ?? 'readonly';
  const isAdmin = isAdminRole(role);

  // Source: any solo map the user can see (owned or shared), or a corp map
  // explicitly flagged as a merge source. Destination: maps the user can write
  // to — solo always, corp only with an editor role AND flagged as a merge
  // destination. Locked maps are excluded as destinations unless we're admin.
  // The server re-checks all of this.
  const sourceOptions = maps.filter((m) => (m.isCorpMap ? m.allowAsMergeSource === true : true));
  const destOptions   = maps.filter((m) => {
    if (m.locked && !isAdmin) return false;
    return m.isCorpMap ? (CORP_WRITE_ROLES.has(role) && m.allowAsMergeDestination === true) : true;
  });

  // Merge from another map, or straight from a file (a map export from nexum,
  // Wanderer, Pathfinder or Tripwire) -- what importing it and merging that
  // map in would do, in one step. With no second map, a file is the only way.
  const [sourceKind, setSourceKind] = useState<'map' | 'file'>(maps.length > 1 ? 'map' : 'file');
  const [file, setFile] = useState<{ name: string; payload: MergeFilePayload | null } | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [destId, setDestId] = useState(
    activeMapId && destOptions.some((m) => m.id === activeMapId) ? activeMapId : '',
  );
  const [includeSignatures, setIncludeSignatures] = useState(true);
  const [includeStructures, setIncludeStructures] = useState(true);
  const [includeNotes, setIncludeNotes] = useState(true);
  const [includeDrawings, setIncludeDrawings] = useState(true);
  const [tidyAfter, setTidyAfter] = useState(false);
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sameMap  = sourceKind === 'map' && !!sourceId && sourceId === destId;
  const hasSource = sourceKind === 'map' ? !!sourceId : !!file?.payload;
  const canMerge = hasSource && !!destId && !sameMap && !busy;

  function openFile(f: File | undefined) {
    if (!f) return;
    setError(null);
    if (f.size > MAX_FILE) { setFile(null); setError(t('merge.fileTooBig')); return; }
    f.text()
      .then((raw) => setFile({ name: f.name, payload: mergeFilePayload(raw, f.name) }))
      .catch(() => { setFile(null); setError(t('merge.fileUnreadable')); });
  }

  async function doMerge() {
    if (!canMerge) return;
    setBusy(true);
    setError(null);
    try {
      const include = { signatures: includeSignatures, structures: includeStructures, notes: includeNotes, drawings: includeDrawings };
      const r = sourceKind === 'file' && file?.payload
        ? await api<MergeResult>(`/api/maps/${destId}/merge-file`, {
          method: 'POST',
          body: JSON.stringify({ ...file.payload, include }),
        })
        : await api<MergeResult>(`/api/maps/${destId}/merge`, {
          method: 'POST',
          body: JSON.stringify({ sourceId, include }),
        });
      const a = r.added;
      toast.success(
        t('merge.merged', { systems: a.systems, connections: a.connections, signatures: a.signatures, structures: a.structures }),
      );
      // Lay the merged map out by the star map (Tidy), so two region maps
      // sit side by side like the in-game map. The merge itself is done:
      // a layout failure only says so.
      if (tidyAfter) {
        await api(`/api/maps/${destId}/geographic-layout`, { method: 'POST' })
          .catch(() => toast.error(t('merge.tidyFailed')));
      }
      await loadMaps();
      await switchMap(destId);
      requestFitView();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('merge.mergeFailed'));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal__header">
          <h2 className="modal__title">{t('merge.title')}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('actions.close')}>
            <XIcon size={16} weight="bold" />
          </button>
        </div>

        <div className="modal__body">
          <div className="field">
            <span>{t('merge.mergeFrom')}</span>
            <div className="copymap__type-group">
              {(['map', 'file'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`copymap__type-btn${sourceKind === k ? ' copymap__type-btn--active' : ''}`}
                  onClick={() => { setSourceKind(k); setError(null); }}
                >
                  {k === 'map' ? t('merge.fromMap') : t('merge.fromFile')}
                </button>
              ))}
            </div>
          </div>

          {sourceKind === 'map' ? (
            <label className="field">
              <span>{t('merge.sourceMap')}</span>
              <Select
                value={sourceId}
                onChange={(v) => setSourceId(v)}
                placeholder={t('merge.selectSource')}
                options={sourceOptions.map((m) => ({ value: m.id, label: mapLabel(t, m) }))}
              />
            </label>
          ) : (
            <div className="field">
              <span>{t('merge.sourceFile')}</span>
              <label className="btn btn--ghost">
                {t('merge.chooseFile')}
                <input type="file" accept=".json,.txt,application/json,text/plain" hidden
                  onChange={(e) => { openFile(e.target.files?.[0]); e.target.value = ''; }} />
              </label>
              {file && (file.payload
                ? <div className="map-sidebar__hint">
                  {t('merge.fileReady', { name: file.name, format: MERGE_FILE_FORMAT_NAMES[file.payload.format] })}
                </div>
                : <div className="map-sidebar__hint map-sidebar__hint--error">{t('merge.fileUnknown', { name: file.name })}</div>)}
            </div>
          )}

          <label className="field">
            <span>{t('merge.destMap')}</span>
            <Select
              value={destId}
              onChange={(v) => setDestId(v)}
              placeholder={t('merge.selectDest')}
              options={destOptions.map((m) => ({ value: m.id, label: mapLabel(t, m) }))}
            />
          </label>

          {sameMap && (
            <div className="map-sidebar__hint map-sidebar__hint--error">
              {t('merge.differentMaps')}
            </div>
          )}

          <div className="field">
            <span>{t('merge.include')}</span>
            <label className="map-sidebar__row map-sidebar__toggle-row">
              <span className="map-sidebar__label">{t('merge.signatures')}</span>
              <input
                type="checkbox"
                className="map-sidebar__toggle-input"
                checked={includeSignatures}
                onChange={(e) => setIncludeSignatures(e.target.checked)}
              />
            </label>
            <label className="map-sidebar__row map-sidebar__toggle-row">
              <span className="map-sidebar__label">{t('merge.structures')}</span>
              <input
                type="checkbox"
                className="map-sidebar__toggle-input"
                checked={includeStructures}
                onChange={(e) => setIncludeStructures(e.target.checked)}
              />
            </label>
            <label className="map-sidebar__row map-sidebar__toggle-row">
              <span className="map-sidebar__label">{t('merge.notes')}</span>
              <input
                type="checkbox"
                className="map-sidebar__toggle-input"
                checked={includeNotes}
                onChange={(e) => setIncludeNotes(e.target.checked)}
              />
            </label>
            <label className="map-sidebar__row map-sidebar__toggle-row">
              <span className="map-sidebar__label">{t('merge.drawings')}</span>
              <input
                type="checkbox"
                className="map-sidebar__toggle-input"
                checked={includeDrawings}
                onChange={(e) => setIncludeDrawings(e.target.checked)}
              />
            </label>
            <label className="map-sidebar__row map-sidebar__toggle-row">
              <span className="map-sidebar__label">{t('merge.tidyAfter')}</span>
              <input
                type="checkbox"
                className="map-sidebar__toggle-input"
                checked={tidyAfter}
                onChange={(e) => setTidyAfter(e.target.checked)}
              />
            </label>
          </div>

          <div className="map-sidebar__hint">
            <Trans i18nKey="merge.hint" />
          </div>

          {error && <div className="map-sidebar__hint map-sidebar__hint--error">{error}</div>}

          <div className="modal__actions">
            <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
              {t('actions.cancel')}
            </button>
            <button type="button" className="btn btn--primary" onClick={doMerge} disabled={!canMerge}>
              {busy ? t('merge.merging') : t('merge.merge')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
