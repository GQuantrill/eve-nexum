import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { XIcon } from '../../icons';
import { api } from '../../api/client';
import { useMapStore } from '../../store/mapStore';
import { useAuth, isAdminRole, isAllianceAdminRole } from '../../context/AuthContext';
import { toast } from '../../utils/toastStore';
import { Select } from './Select';
import { countPersonalMaps } from '../../utils/personalMaps';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import { useSearchKeys } from '../../hooks/useSearchKeys';
import { MapLayoutFields, type MapLayoutValue } from './MapLayoutFields';
import { saveMapLayout } from '../../utils/mapLayout';

type MapScope = 'personal' | 'corp' | 'alliance';

interface Region {
  id: number;
  name: string;
  systemCount: number;
  positionedCount: number;
}

const MAX_REGION_RESULTS = 8;

// Unified "create map" modal: name, an optional personal/corp selector (only
// for users with corp roles), and an optional region search. Blank region →
// a normal blank map; a selected region seeds the map with that region's
// systems + stargates (POST /api/maps/from-region). Replaces the old dual
// "+ Personal/Corp Map" buttons and the name PromptModal.
export function CreateMapModal({ onClose }: { onClose: () => void }) {
  useEscapeClose(onClose);
  const { t } = useTranslation();
  const maps             = useMapStore((s) => s.maps);
  const maxMaps          = useMapStore((s) => s.maxMaps);
  const maxCorpMaps      = useMapStore((s) => s.maxCorpMaps);
  const corpMapCount     = useMapStore((s) => s.corpMapCount);
  const maxAllianceMaps  = useMapStore((s) => s.maxAllianceMaps);
  const allianceMapCount = useMapStore((s) => s.allianceMapCount);
  const createMap        = useMapStore((s) => s.createMap);
  const createFromRegion = useMapStore((s) => s.createFromRegion);
  const { user } = useAuth();

  // Corp maps exist whenever the deployment is corp- OR alliance-gated: in an
  // alliance a corp keeps corp-private maps without needing a CORP_ID list.
  const canCorp     = (!!user?.corpMode || !!user?.allianceMode) && (user?.role === 'full' || (!!user && isAdminRole(user.role)));
  const canAlliance = !!user?.allianceMode && !!user && isAllianceAdminRole(user.role);
  const atPersonalLimit = countPersonalMaps(maps) >= maxMaps;
  const atCorpLimit     = corpMapCount >= maxCorpMaps;
  const atAllianceLimit = allianceMapCount >= maxAllianceMaps;

  const [name, setName]   = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [scope, setScope] = useState<MapScope>('personal');
  const isCorp     = scope === 'corp';
  const isAlliance = scope === 'alliance';
  // Corp/alliance-only map-level "Don't track K-space" policy; ignored (and
  // forced false server-side) for personal maps.
  const [skipKspace, setSkipKspace] = useState(false);
  // The map's own layout for new systems; each pilot's choice unless set.
  const [layout, setLayout] = useState<MapLayoutValue>({ placementPattern: '', placementDirection: 'east', autoRedraw: false });

  const [regions, setRegions] = useState<Region[]>([]);
  const [query, setQuery]     = useState('');
  const [region, setRegion]   = useState<Region | null>(null);

  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the region list once (K-space only, from the server).
  useEffect(() => {
    api<{ regions: Region[] }>('/api/regions')
      .then((r) => setRegions(r.regions))
      .catch(() => { /* picker just stays empty; blank maps still work */ });
  }, []);

  // Type-to-filter results, hidden once a region is chosen.
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || region) return [];
    return regions.filter((r) => r.name.toLowerCase().includes(q)).slice(0, MAX_REGION_RESULTS);
  }, [query, region, regions]);

  function selectRegion(r: Region) {
    setRegion(r);
    setQuery(r.name);
    // Default the map name to the region unless the user typed their own.
    if (!nameTouched) setName(r.name);
  }

  // Enter picks the highlighted region rather than submitting the form under it.
  const keys = useSearchKeys(results, query, (r) => r.name, selectRegion);

  function clearRegion() {
    setRegion(null);
    setQuery('');
  }

  const limitForChoice = isAlliance ? atAllianceLimit : isCorp ? atCorpLimit : atPersonalLimit;
  const canSubmit = !busy && name.trim().length > 0 && !limitForChoice;

  async function submit() {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const trimmed = name.trim();
      const skip = (isCorp || isAlliance) && skipKspace;
      if (region) {
        await createFromRegion(region.id, trimmed, isCorp, isAlliance, skip);
        toast.success(t('createMap.created', { name: trimmed, region: region.name }));
      } else {
        await createMap(trimmed, isCorp, isAlliance, skip);
      }
      // The new map is the active one now: give it its layout, if one was chosen.
      if (layout.placementPattern) await saveMapLayout(layout);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('createMap.createFailed'));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal__header">
          <h2 className="modal__title">{t('createMap.title')}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('actions.close')}>
            <XIcon size={16} weight="bold" />
          </button>
        </div>

        <div className="modal__body">
          <label className="field">
            <span>{t('createMap.mapName')}</span>
            <input
              type="text"
              value={name}
              autoFocus
              placeholder={t('createMap.namePlaceholder')}
              onChange={(e) => { setName(e.target.value); setNameTouched(true); }}
              maxLength={200}
            />
          </label>

          {(canCorp || canAlliance) && (
            <label className="field">
              <span>{t('createMap.type')}</span>
              <Select
                value={scope}
                onChange={(v) => setScope(v as MapScope)}
                options={[
                  { value: 'personal', label: t('createMap.personal') },
                  ...(canCorp     ? [{ value: 'corp',     label: t('createMap.corp') }]     : []),
                  ...(canAlliance ? [{ value: 'alliance', label: t('createMap.alliance') }] : []),
                ]}
              />
            </label>
          )}

          {(isCorp || isAlliance) && (
            <div className="field">
              <label className="map-sidebar__row map-sidebar__toggle-row">
                <span className="map-sidebar__label">{t('createMap.skipKspace')}</span>
                <input type="checkbox" className="map-sidebar__toggle-input"
                  checked={skipKspace} onChange={(e) => setSkipKspace(e.target.checked)} />
              </label>
              <div className="map-sidebar__hint">{t('createMap.skipKspaceHint')}</div>
            </div>
          )}

          <div className="field">
            <MapLayoutFields value={layout} onChange={(p) => setLayout((l) => ({ ...l, ...p }))} />
          </div>

          <div className="field">
            <span>{t('createMap.regionLabel')}</span>
            <div className="search-field">
              <div className="search-field__wrap">
                <input
                  type="text"
                  className={`search-field__input${region ? ' search-field__input--selected' : ''}`}
                  value={query}
                  placeholder={t('createMap.regionPlaceholder')}
                  autoComplete="off"
                  readOnly={!!region}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={keys.onKeyDown}
                />
                {region && (
                  <button type="button" className="search-field__clear" onClick={clearRegion} aria-label={t('createMap.clearRegion')}>
                    ✕
                  </button>
                )}
              </div>
              {results.length > 0 && (
                <ul className="search-results" role="listbox">
                  {results.map((r, i) => (
                    <li
                      key={r.id}
                      className={`search-results__item${i === keys.active ? ' search-results__item--active' : ''}`}
                      role="option"
                      aria-selected={i === keys.active}
                      onMouseEnter={() => keys.setActive(i)}
                      onMouseDown={(e) => { e.preventDefault(); selectRegion(r); }}
                    >
                      <span>{r.name}</span>
                      <span className="search-results__class">{t('units.systems', { count: r.systemCount })}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {region && (
            <div className="map-sidebar__hint">
              {t('createMap.regionHint', { count: region.systemCount, region: region.name })}
            </div>
          )}
          {limitForChoice && (
            <div className="map-sidebar__hint map-sidebar__hint--error">
              {isAlliance
                ? t('createMap.allianceLimit', { max: maxAllianceMaps })
                : isCorp
                  ? t('createMap.corpLimit', { max: maxCorpMaps })
                  : t('createMap.personalLimit', { max: maxMaps })}
            </div>
          )}
          {error && <div className="map-sidebar__hint map-sidebar__hint--error">{error}</div>}

          <div className="modal__actions">
            <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>{t('actions.cancel')}</button>
            <button type="button" className="btn btn--primary" onClick={submit} disabled={!canSubmit}>
              {busy ? t('createMap.creating') : t('createMap.create')}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
