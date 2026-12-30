// The new layout's two windows (ui-streamline-design.md): Settings (yours,
// across every map) and Map settings (the open map's, for everyone on it).
// Both list the registry by category, common options first and the rest
// under "More options", with a search over everything.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../store/mapStore';
import { useEscapeClose } from '../hooks/useEscapeClose';
import { applySettingsFilter } from '../utils/settingsFilter';
import { startTour } from '../utils/tour';
import { CaretDownIcon, CaretRightIcon } from '../icons';
import { ME_CATEGORIES, MAP_CATEGORIES, settingsIn, type SettingEntry } from './registry';
import { useUiLayout, LAYOUT_NOTE_KEY } from './layout';
import { useUserSetting } from '../hooks/useUserSetting';
import { useMapAccess } from './access';
import { ShowLockedContext } from './lockedContext';

/** Classic or new, at the top of Settings in both layouts. */
export function LayoutSwitch() {
  const { t } = useTranslation();
  const [layout, setLayout] = useUiLayout();
  // Using the switch answers the one-time note too.
  const [, setNoteSeen] = useUserSetting<boolean>(LAYOUT_NOTE_KEY, false);
  return (
    <div className="settings-layout">
      <div className="map-sidebar__row">
        <span className="map-sidebar__label">{t('settingsUi.layout')}</span>
        <div className="map-sidebar__btn-group map-sidebar__btn-group--inline">
          {(['classic', 'new'] as const).map((v) => (
            <button key={v} type="button" className={`toolbar__toggle${layout === v ? ' toolbar__toggle--on' : ''}`}
              aria-pressed={layout === v} onClick={() => { setLayout(v); setNoteSeen(true); }}>
              {t(v === 'new' ? 'settingsUi.layoutNew' : 'settingsUi.layoutClassic')}
            </button>
          ))}
        </div>
      </div>
      <div className="map-sidebar__hint">{t('settingsUi.layoutHint')}</div>
    </div>
  );
}

interface Category {
  id: string;
  label: string;
  entries: SettingEntry[];
  /** Shown at the top of the category (and found by the search). */
  note?: ReactNode;
}

function Entry({ entry }: { entry: SettingEntry }) {
  const C = entry.Component;
  return (
    <div className="settings-entry" data-filter-keywords={entry.keywords?.join(' ') || undefined}>
      <C />
    </div>
  );
}

function CategoryWindow({ title, subtitle, banner, categories, initial, initialQuery, onClose, top, navFoot }: {
  title: string;
  subtitle?: string;
  /** Above the search, e.g. why some settings can't be changed. */
  banner?: ReactNode;
  categories: Category[];
  initial: string | null;
  initialQuery?: string;
  onClose: () => void;
  top?: ReactNode;
  navFoot?: ReactNode;
}) {
  const { t } = useTranslation();
  const [current, setCurrent] = useState(() =>
    categories.some((c) => c.id === initial) ? initial! : categories[0]?.id);
  const [moreOpen, setMoreOpen] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState(initialQuery ?? '');
  const searching = query.trim() !== '';
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    if (applySettingsFilter(body, query) === 0) body.setAttribute('data-filter-empty', '');
    else body.removeAttribute('data-filter-empty');
  });
  useEscapeClose(onClose, true);
  const cat = categories.find((c) => c.id === current) ?? categories[0];

  const group = (c: Category, all: boolean) => {
    // Fold away "more" options only where it saves something: a short
    // category, or one with a single extra, just shows everything.
    const fold = c.entries.filter((e) => e.more).length >= 2 && c.entries.length > 5;
    const basic = fold ? c.entries.filter((e) => !e.more) : c.entries;
    const more = fold ? c.entries.filter((e) => e.more) : [];
    const showMore = all || !!moreOpen[c.id];
    return (
      <section key={c.id} className="settings-window__group" data-filter-group>
        {all && <h3 className="settings-modal__group-title" data-filter-title>{c.label}</h3>}
        {c.note}
        {basic.map((e) => <Entry key={e.id} entry={e} />)}
        {more.length > 0 && !all && (
          <button type="button" className="settings-window__more" aria-expanded={showMore}
            onClick={() => setMoreOpen((m) => ({ ...m, [c.id]: !m[c.id] }))}>
            {showMore ? <CaretDownIcon size={12} weight="bold" /> : <CaretRightIcon size={12} weight="bold" />}
            {t(showMore ? 'settingsUi.less' : 'settingsUi.more')}
          </button>
        )}
        {showMore && more.map((e) => <Entry key={e.id} entry={e} />)}
      </section>
    );
  };

  return createPortal(
    <div className="settings-modal__overlay" onClick={onClose}>
      <div className="settings-modal settings-window" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="settings-modal__head">
          <div>
            <h2 className="settings-modal__title">{title}</h2>
            {subtitle && <div className="settings-window__subtitle">{subtitle}</div>}
          </div>
          <span className="settings-modal__head-actions">
            <button type="button" className="btn btn--ghost" onClick={startTour}>{t('tour.take')}</button>
            <button type="button" className="icon-btn" onClick={onClose} title={t('actions.close')}>✕</button>
          </span>
        </div>
        {top}
        {banner && <div className="settings-window__banner">{banner}</div>}
        <div className="settings-modal__search">
          <input type="search" className="map-sidebar__select map-sidebar__select--full" value={query}
            onChange={(e) => setQuery(e.target.value)} placeholder={t('mapSidebar.settingsSearch')}
            aria-label={t('mapSidebar.settingsSearch')} spellCheck={false}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); } }} />
        </div>
        <div className="settings-window__main">
          <nav className="settings-window__nav">
            {categories.map((c) => (
              <button key={c.id} type="button"
                className={`settings-window__nav-item${!searching && c.id === cat?.id ? ' settings-window__nav-item--active' : ''}`}
                aria-current={!searching && c.id === cat?.id ? 'page' : undefined}
                onClick={() => { setQuery(''); setCurrent(c.id); if (bodyRef.current) bodyRef.current.scrollTop = 0; }}>
                {c.label}
              </button>
            ))}
            {navFoot && <div className="settings-window__nav-foot">{navFoot}</div>}
          </nav>
          <div className="settings-window__body" ref={bodyRef}>
            <p className="map-sidebar__help settings-window__nomatch">{t('mapSidebar.settingsNoMatch')}</p>
            {searching ? categories.map((c) => group(c, true)) : cat && group(cat, false)}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Settings (yours): every map, synced to your account. */
export function SettingsWindow() {
  const { t } = useTranslation();
  const initial = useMapStore((s) => s.settingsCategory);
  const initialQuery = useMapStore((s) => s.settingsQuery);
  const setOpen = useMapStore((s) => s.setMapSettingsOpen);
  const setMapConfigOpen = useMapStore((s) => s.setMapConfigOpen);
  const hasMap = useMapStore((s) => !!s.map.id);
  const categories: Category[] = ME_CATEGORIES.map((id) => ({
    id, label: t(`settingsUi.cat.${id}`), entries: settingsIn('me', id),
  }));
  return (
    <CategoryWindow
      key={`${initial}|${initialQuery}`}
      title={t('mapSidebar.settings')}
      subtitle={t('settingsUi.yoursHint')}
      categories={categories}
      initial={initial}
      initialQuery={initialQuery}
      onClose={() => setOpen(false)}
      top={<div className="settings-window__top"><LayoutSwitch /></div>}
      navFoot={hasMap && (
        <button type="button" className="settings-window__nav-item settings-window__nav-link" onClick={() => setMapConfigOpen(true)}>
          {t('settingsUi.openMapSettings')}
        </button>
      )}
    />
  );
}

/** Map settings: the open map's own, for everyone on it. Settings the pilot
 *  can't change show read-only, with who can at the top. */
export function MapSettingsWindow() {
  const { t } = useTranslation();
  const mapName = useMapStore((s) => s.map.name);
  const initial = useMapStore((s) => s.mapConfigCategory);
  const initialQuery = useMapStore((s) => s.mapConfigQuery);
  const setOpen = useMapStore((s) => s.setMapConfigOpen);
  const openSettingsAt = useMapStore((s) => s.openSettingsAt);
  const { isCorpMap, isAllianceMap, isOrgMap, canEditMapSettings, canShare } = useMapAccess();
  const kind = isAllianceMap ? 'Alliance' : isCorpMap ? 'Corp' : 'Owner';
  const categories: Category[] = MAP_CATEGORIES
    .filter((id) => id !== 'policy' || isOrgMap)
    .map((id) => ({
      id, label: t(`settingsUi.mapCat.${id}`), entries: settingsIn('map', id),
      note: id === 'sharing' && !canShare
        ? <p className="map-sidebar__help">{t(`settingsUi.share${kind}`)}</p>
        : undefined,
    }));
  return (
    <ShowLockedContext.Provider value={true}>
      <CategoryWindow
        key={`${initial}|${initialQuery}`}
        title={t('settingsUi.mapSettings')}
        subtitle={t('settingsUi.appliesToAll', { name: mapName })}
        banner={!canEditMapSettings ? t(`settingsUi.locked${kind}`) : undefined}
        categories={categories}
        initial={initial}
        initialQuery={initialQuery}
        onClose={() => setOpen(false)}
        navFoot={(
          <button type="button" className="settings-window__nav-item settings-window__nav-link" onClick={() => openSettingsAt(null)}>
            {t('settingsUi.openYourSettings')}
          </button>
        )}
      />
    </ShowLockedContext.Provider>
  );
}
