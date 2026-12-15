import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { SystemClass, WormholeEffect } from '../../types';
import { SYSTEM_CLASSES, WORMHOLE_EFFECTS, CLASS_LABELS, EFFECT_LABELS } from '../../data/wormholes';
import { useEsiSearch, fetchSystemDetail, systemResultLabel } from '../../hooks/useEsiSearch';
import { useMapStore } from '../../store/mapStore';
import { useCharacterLocation } from '../../hooks/useCharacterLocation';
import { useAuth } from '../../context/AuthContext';
import { Select } from './Select';
import { useSearchKeys } from '../../hooks/useSearchKeys';

type SystemOpts = {
  eveSystemId?: number | null;
  effect?: WormholeEffect;
  statics?: string[];
  regionName?: string | null;
  npcType?: string | null;
  /** Which way across New Eden a K-space system lies (for placing it beside a
   *  wormhole); never stored on the system. */
  bearing?: number | null;
  /** Its spot on the star map (K-space only); never stored on the system. */
  star?: { x: number; y: number } | null;
};

interface Props {
  position: { x: number; y: number };
  onClose: () => void;
  /** When provided, called instead of the store's addSystem (e.g. demo mode). */
  onSubmit?: (name: string, systemClass: SystemClass, position: { x: number; y: number }, opts: SystemOpts) => void;
  /** Overrides the heading. The dialog is also used to add-and-connect, where
   *  "Add System" alone understates what picking a result will do. */
  title?: string;
}

export function AddSystemModal({ position, onClose, onSubmit, title }: Props) {
  const { t } = useTranslation();
  const storeAddSystem = useMapStore((s) => s.addSystem);
  const map            = useMapStore((s) => s.map);

  const onMapIds   = new Set(map.systems.map((s) => s.eveSystemId).filter((id): id is number => id !== null));
  const onMapNames = new Set(map.systems.map((s) => s.name.toLowerCase()));

  function isOnMap(id: number, name: string) {
    if (onSubmit) return false;
    return onMapIds.has(id) || onMapNames.has(name.toLowerCase());
  }

  // Where the pilot is: their live location, falling back to the last system
  // they were seen in — the same fallback the routing panes use, so the button
  // is still there while you're logged out of EVE.
  const liveHere  = useCharacterLocation().system;
  const lastKnown = useAuth().user?.lastKnownSystem ?? null;
  const here = liveHere
    ? { eveSystemId: liveHere.eveSystemId, name: liveHere.name }
    : (lastKnown?.id != null && lastKnown.name
        ? { eveSystemId: lastKnown.id, name: lastKnown.name }
        : null);
  const hereOnMap = here ? isOnMap(here.eveSystemId, here.name) : false;
  const [addingHere, setAddingHere] = useState(false);

  async function addHere() {
    if (!here) return;
    setAddingHere(true);
    try {
      // Resolve class / effect / statics exactly as picking from the search
      // does, so the node is identical however it was added. The last-known
      // fallback carries none of that, and even the live location is worth
      // re-reading rather than trusting two code paths to agree.
      const detail = await fetchSystemDetail(here.eveSystemId);
      const opts: SystemOpts = {
        eveSystemId: here.eveSystemId,
        effect:      (detail.effect as WormholeEffect) ?? 'none',
        statics:     detail.statics,
        regionName:  detail.regionName ?? null,
        npcType:     detail.npcType ?? null,
        bearing:     detail.bearing ?? null,
        star:        detail.star ?? null,
      };
      const cls = (detail.systemClass as SystemClass) ?? 'C3';
      if (onSubmit) onSubmit(here.name, cls, position, opts);
      else storeAddSystem(here.name, cls, position, opts);
      onClose();
    } catch {
      setAddingHere(false);   // leave the modal open so it can be retried
    }
  }

  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [systemClass, setSystemClass] = useState<SystemClass>('C3');
  const [effect, setEffect] = useState<WormholeEffect>('none');
  const [statics, setStatics] = useState('');
  const [regionName, setRegionName] = useState<string | null>(null);
  const [npcType, setNpcType] = useState<string | null>(null);
  const [bearing, setBearing] = useState<number | null>(null);
  const [star, setStar] = useState<{ x: number; y: number } | null>(null);
  const [systemName, setSystemName] = useState('');
  const [loadingDetail, setLoadingDetail] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchFieldRef = useRef<HTMLDivElement>(null);
  const [dropdownPos, setDropdownPos] = useState<{ top: number; left: number; width: number } | null>(null);

  const { results, loading } = useEsiSearch(query);

  const isSelected  = selectedId !== null;
  const showResults = !isSelected && results.length > 0 && query.length >= 2;
  // Offer an "Unknown" placeholder node when the query is a prefix of "unknown".
  const showUnknown = !isSelected && query.trim().length >= 2 && 'unknown'.startsWith(query.trim().toLowerCase());
  const showEmpty   = !isSelected && results.length === 0 && query.length >= 2 && !loading && !showUnknown;

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const want = results.length > 0
      || (!isSelected && query.trim().length >= 2 && 'unknown'.startsWith(query.trim().toLowerCase()));
    if (want && searchFieldRef.current) {
      const r = searchFieldRef.current.getBoundingClientRect();
      setDropdownPos({ top: r.bottom + 4, left: r.left, width: r.width });
    } else {
      setDropdownPos(null);
    }
  }, [results, query, isSelected]);

  async function selectResult(id: number, name: string) {
    if (isOnMap(id, name)) return;

    setQuery(name);
    setSystemName(name);
    setSelectedId(id);
    inputRef.current?.focus();

    setLoadingDetail(true);
    try {
      const detail = await fetchSystemDetail(id);
      setSystemClass((detail.systemClass as SystemClass) ?? 'C3');
      setEffect((detail.effect as WormholeEffect) ?? 'none');
      setStatics(detail.statics.join(', '));
      setRegionName(detail.regionName ?? null);
      setNpcType(detail.npcType ?? null);
      setBearing(detail.bearing ?? null);
      setStar(detail.star ?? null);
    } catch {
      // leave fields as-is
    } finally {
      setLoadingDetail(false);
    }
  }

  // Add an "Unknown" placeholder node (no eve id). Numbered so several can
  // coexist — the store dedupes placeholders by name, and multiple unmapped
  // wormholes is the whole point.
  function selectUnknown() {
    const taken = new Set(map.systems.filter((s) => s.eveSystemId == null).map((s) => s.name.toLowerCase()));
    let name = 'Unknown', n = 1;
    while (taken.has(name.toLowerCase())) { n += 1; name = `Unknown ${n}`; }
    const opts: SystemOpts = { eveSystemId: null, effect: 'none', statics: [], regionName: null, npcType: null };
    if (onSubmit) onSubmit(name, 'unknown', position, opts);
    else storeAddSystem(name, 'unknown', position, opts);
    onClose();
  }

  // The rows the dropdown lists, in its order: the Unknown placeholder, then
  // the search results. Systems already on the map show but can't be picked.
  const listed: Array<{ id: number; name: string } | null> = isSelected ? []
    : [...(showUnknown ? [null] : []), ...results];
  const keys = useSearchKeys(
    listed, query,
    (r) => r?.name ?? 'Unknown',
    (r) => { if (r) selectResult(r.id, r.name); else selectUnknown(); },
    (r) => r != null && isOnMap(r.id, r.name),
  );
  const unknownOffset = showUnknown ? 1 : 0;

  function clearSelection() {
    setQuery('');
    setSystemName('');
    setSelectedId(null);
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function handleInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    setQuery(e.target.value);
    setSystemName('');
    setSelectedId(null);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      if (showResults) {
        e.stopPropagation();
        clearSelection();
      } else {
        onClose();
      }
      return;
    }

    keys.onKeyDown(e);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!systemName) return;
    const opts: SystemOpts = {
      eveSystemId: selectedId,
      effect,
      statics: statics.split(',').map((s) => s.trim()).filter(Boolean),
      regionName,
      npcType,
      bearing: selectedId != null ? bearing : null,
      star: selectedId != null ? star : null,
    };
    if (onSubmit) {
      onSubmit(systemName, systemClass, position, opts);
    } else {
      storeAddSystem(systemName, systemClass, position, opts);
    }
    onClose();
  }

  const isWormhole = ['C1','C2','C3','C4','C5','C6','Thera','Pochven','Drifter'].includes(systemClass);

  return (
    <>
    {createPortal(
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal__header">
          <h2 className="modal__title">{title ?? t('addSystem.title')}</h2>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>

        <form className="modal__body" onSubmit={handleSubmit}>
          <div className="search-field" ref={searchFieldRef}>
            <label className="field__label">{t('addSystem.systemName')}</label>
            <div className="search-field__wrap">
              <input
                ref={inputRef}
                className={`search-field__input${isSelected ? ' search-field__input--selected' : ''}`}
                type="text"
                value={query}
                onChange={handleInputChange}
                onKeyDown={handleKeyDown}
                placeholder={t('addSystem.searchPlaceholder')}
                autoComplete="off"
                role="combobox"
                aria-expanded={showResults}
                aria-autocomplete="list"
                readOnly={isSelected}
              />
              {isSelected && (
                <button
                  type="button"
                  className="search-field__clear"
                  onClick={clearSelection}
                  aria-label={t('addSystem.clearSelection')}
                >
                  ✕
                </button>
              )}
              {loading && !isSelected && <span className="search-field__spinner" />}
            </div>


            {showEmpty && (
              <p className="search-field__empty">{t('addSystem.noResults', { query })}</p>
            )}
          </div>

          {isSelected && isWormhole && (
          <div className="modal__row">
            <label className="field">
              <span>{t('addSystem.class')}</span>
              <Select
                value={systemClass}
                onChange={(v) => setSystemClass(v as SystemClass)}
                disabled={loadingDetail || isSelected}
                options={SYSTEM_CLASSES.map((c) => ({ value: c, label: CLASS_LABELS[c] }))}
              />
            </label>

            <label className="field">
              <span>{t('addSystem.effect')}</span>
              <Select
                value={effect}
                onChange={(v) => setEffect(v as WormholeEffect)}
                disabled={loadingDetail || isSelected}
                options={WORMHOLE_EFFECTS.map((ef) => ({ value: ef, label: EFFECT_LABELS[ef] || t('addSystem.effectNone') }))}
              />
            </label>
          </div>
          )}

          {isSelected && isWormhole && (
            <label className="field">
              <span>{t('addSystem.statics')}</span>
              <input
                type="text"
                value={statics}
                onChange={(e) => setStatics(e.target.value)}
                placeholder={t('addSystem.staticsPlaceholder')}
                readOnly
                disabled={loadingDetail || !isSelected}
              />
            </label>
          )}

          <div className="modal__actions">
            <button type="button" className="btn btn--ghost" onClick={onClose}>{t('actions.cancel')}</button>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={!systemName || loadingDetail}
            >
              {loadingDetail ? t('addSystem.loading') : t('addSystem.add')}
            </button>
            {/* One click to add where you're standing. Disabled with the reason
                on hover once it's on the map, rather than hidden, so it doesn't
                just silently go missing. */}
            {here && (
              <button
                type="button"
                className="btn btn--primary add-system__here"
                onClick={() => void addHere()}
                disabled={hereOnMap || addingHere}
                title={hereOnMap ? t('addSystem.hereOnMap', { system: here.name }) : undefined}
              >
                {addingHere ? t('addSystem.loading') : t('addSystem.addHere', { system: here.name })}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>,
    document.body,
    )}
    {(showResults || showUnknown) && dropdownPos && createPortal(
      <ul
        className="search-results"
        role="listbox"
        style={{ position: 'fixed', top: dropdownPos.top, left: dropdownPos.left, width: dropdownPos.width, zIndex: 2000 }}
      >
        {showUnknown && (
          <li className={`search-results__item${keys.active === 0 ? ' search-results__item--active' : ''}`} role="option"
            aria-selected={keys.active === 0}
            onMouseDown={(e) => { e.preventDefault(); selectUnknown(); }}
            onMouseEnter={() => keys.setActive(0)}>
            <span>{t('addSystem.unknownOption')}</span>
            <span className="search-results__class">?</span>
          </li>
        )}
        {results.map((r, i) => {
          const alreadyOnMap = isOnMap(r.id, r.name);
          return (
            <li
              key={r.id}
              className={`search-results__item${i + unknownOffset === keys.active ? ' search-results__item--active' : ''}${alreadyOnMap ? ' search-results__item--disabled' : ''}`}
              role="option"
              aria-disabled={alreadyOnMap}
              onMouseDown={(e) => { e.preventDefault(); selectResult(r.id, r.name); }}
              aria-selected={i + unknownOffset === keys.active}
              onMouseEnter={() => keys.setActive(i + unknownOffset)}
            >
              <span>{r.name}</span>
              <span className="search-results__class">
                {alreadyOnMap ? t('addSystem.onMap') : systemResultLabel(r)}
              </span>
            </li>
          );
        })}
      </ul>,
      document.body,
    )}
    </>
  );
}
