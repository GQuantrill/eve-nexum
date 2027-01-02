// The clean layout's Settings window (ui-streamline-design.md): two tabs,
// Your settings (every map, synced to your account) and This map (the open
// map's own, for everyone on it). Each lists the registry by category, common
// options first and the rest under "More options"; the search covers both.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../store/mapStore';
import { useEscapeClose } from '../hooks/useEscapeClose';
import { useDragWindow } from './useDragWindow';
import { applySettingsFilter } from '../utils/settingsFilter';
import { startTour } from '../utils/tour';
import { CaretDownIcon, CaretRightIcon, LockIcon } from '../icons';
import { ME_CATEGORIES, MAP_CATEGORIES, settingsIn, type SettingEntry } from './registry';
import { useUiLayout, LAYOUT_NOTE_KEY } from './layout';
import { useUserSetting } from '../hooks/useUserSetting';
import { useMapAccess } from './access';
import { ShowLockedContext } from './lockedContext';

/** Classic or new, at the top of Settings in both layouts. */
export function LayoutSwitch({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const [layout, setLayout] = useUiLayout();
  // Using the switch answers the one-time note too.
  const [, setNoteSeen] = useUserSetting<boolean>(LAYOUT_NOTE_KEY, false);
  const buttons = (
    <div className="map-sidebar__btn-group map-sidebar__btn-group--inline" role="group" aria-label={t('settingsUi.layout')}>
      {(['classic', 'new'] as const).map((v) => (
        <button key={v} type="button" className={`toolbar__toggle${layout === v ? ' toolbar__toggle--on' : ''}`}
          aria-pressed={layout === v} onClick={() => { setLayout(v); setNoteSeen(true); }}>
          {t(v === 'new' ? 'settingsUi.layoutNew' : 'settingsUi.layoutClassic')}
        </button>
      ))}
    </div>
  );
  // In the clean window's header: one small line, the explanation on hover.
  if (compact) {
    return (
      <span className="settings-layout settings-layout--compact" title={t('settingsUi.layoutHint')}>
        <span className="settings-layout__label">{t('settingsUi.layout')}</span>
        {buttons}
      </span>
    );
  }
  return (
    <div className="settings-layout">
      <div className="map-sidebar__row">
        <span className="map-sidebar__label">{t('settingsUi.layout')}</span>
        {buttons}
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

type Tab = 'me' | 'map';

/** The clean Settings window. `tab` is where it opens; the pilot can switch,
 *  and a search looks through both tabs. */
function SettingsTabsWindow({ tab: initialTab, initial, initialQuery, onClose }: {
  tab: Tab;
  initial: string | null;
  initialQuery?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mapName = useMapStore((s) => s.map.name);
  const hasMap = useMapStore((s) => !!s.map.id);
  const { isCorpMap, isAllianceMap, isOrgMap, canEditMapSettings, canShare } = useMapAccess();
  const kind = isAllianceMap ? 'Alliance' : isCorpMap ? 'Corp' : 'Owner';

  const meCats: Category[] = ME_CATEGORIES.map((id) => ({
    id, label: t(`settingsUi.cat.${id}`), entries: settingsIn('me', id),
  }));
  const mapCats: Category[] = hasMap ? MAP_CATEGORIES
    .filter((id) => id !== 'policy' || isOrgMap)
    .map((id) => ({
      id, label: t(`settingsUi.mapCat.${id}`), entries: settingsIn('map', id),
      note: id === 'sharing' && !canShare
        ? <p className="map-sidebar__help">{t(`settingsUi.share${kind}`)}</p>
        : undefined,
    })) : [];

  const [tab, setTab] = useState<Tab>(initialTab === 'map' && hasMap ? 'map' : 'me');
  const cats = tab === 'map' ? mapCats : meCats;
  const [current, setCurrent] = useState<Record<Tab, string | undefined>>(() => ({
    me: initialTab === 'me' && meCats.some((c) => c.id === initial) ? initial! : meCats[0]?.id,
    map: initialTab === 'map' && mapCats.some((c) => c.id === initial) ? initial! : mapCats[0]?.id,
  }));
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
  // A floating window: dragged by its title bar, and a click on the map
  // behind it doesn't close it (only the close button or Esc do).
  const drag = useDragWindow('nexum.ui.settingsWindowPos');
  const cat = cats.find((c) => c.id === current[tab]) ?? cats[0];
  const toTop = () => { if (bodyRef.current) bodyRef.current.scrollTop = 0; };

  const group = (c: Category, scope: Tab, all: boolean) => {
    // Fold away "more" options only where it saves something: a short
    // category, or one with a single extra, just shows everything.
    const fold = c.entries.filter((e) => e.more).length >= 2 && c.entries.length > 5;
    const basic = fold ? c.entries.filter((e) => !e.more) : c.entries;
    const more = fold ? c.entries.filter((e) => e.more) : [];
    const key = `${scope}:${c.id}`;
    const showMore = all || !!moreOpen[key];
    const section = (
      <section key={key} className="settings-window__group" data-filter-group>
        {all && (
          <h3 className="settings-modal__group-title" data-filter-title>
            {scope === 'map' ? `${t('settingsUi.tabMap')} · ${c.label}` : c.label}
          </h3>
        )}
        {c.note}
        {basic.map((e) => <Entry key={e.id} entry={e} />)}
        {more.length > 0 && !all && (
          <button type="button" className="settings-window__more" aria-expanded={showMore}
            onClick={() => setMoreOpen((m) => ({ ...m, [key]: !m[key] }))}>
            {showMore ? <CaretDownIcon size={12} weight="bold" /> : <CaretRightIcon size={12} weight="bold" />}
            {t(showMore ? 'settingsUi.less' : 'settingsUi.more')}
          </button>
        )}
        {showMore && more.map((e) => <Entry key={e.id} entry={e} />)}
      </section>
    );
    // Map settings the pilot can't change still show, greyed out.
    return scope === 'map'
      ? <ShowLockedContext.Provider key={key} value={true}>{section}</ShowLockedContext.Provider>
      : section;
  };

  const tabButton = (id: Tab, label: string, locked = false) => (
    <button type="button" role="tab" aria-selected={!searching && tab === id}
      className={`settings-modal__tab${!searching && tab === id ? ' settings-modal__tab--active' : ''}`}
      onClick={() => { setQuery(''); setTab(id); toTop(); }}>
      {label}
      {locked && <LockIcon size={12} weight="bold" className="settings-window__tab-lock" aria-label={t(`settingsUi.locked${kind}`)} />}
    </button>
  );

  return createPortal(
    <div className="settings-modal__overlay settings-modal__overlay--float">
      <div className="settings-modal settings-window" role="dialog" aria-label={t('mapSidebar.settings')} style={drag.style}>
        <div className="settings-modal__head settings-modal__head--drag" onPointerDown={drag.onHeadPointerDown}>
          <div>
            <h2 className="settings-modal__title">{t('mapSidebar.settings')}</h2>
            <div className="settings-window__subtitle">
              {tab === 'map' && !searching ? t('settingsUi.appliesToAll', { name: mapName }) : t('settingsUi.yoursHint')}
            </div>
          </div>
          <span className="settings-modal__head-actions">
            <LayoutSwitch compact />
            <button type="button" className="btn btn--ghost" onClick={startTour}>{t('tour.take')}</button>
            <button type="button" className="icon-btn" onClick={onClose} title={t('actions.close')}>✕</button>
          </span>
        </div>
        {hasMap && (
          <div className="settings-modal__tabs" role="tablist">
            {tabButton('me', t('settingsUi.tabYours'))}
            {tabButton('map', t('settingsUi.tabMap'), !canEditMapSettings)}
          </div>
        )}
        {tab === 'map' && !searching && !canEditMapSettings && (
          <div className="settings-window__banner">{t(`settingsUi.locked${kind}`)}</div>
        )}
        <div className="settings-modal__search">
          <input type="search" className="map-sidebar__select map-sidebar__select--full" value={query}
            onChange={(e) => setQuery(e.target.value)} placeholder={t('mapSidebar.settingsSearch')}
            aria-label={t('mapSidebar.settingsSearch')} spellCheck={false}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); } }} />
        </div>
        <div className="settings-window__main">
          <nav className="settings-window__nav">
            {cats.map((c) => (
              <button key={c.id} type="button"
                className={`settings-window__nav-item${!searching && c.id === cat?.id ? ' settings-window__nav-item--active' : ''}`}
                aria-current={!searching && c.id === cat?.id ? 'page' : undefined}
                onClick={() => { setQuery(''); setCurrent((m) => ({ ...m, [tab]: c.id })); toTop(); }}>
                {c.label}
              </button>
            ))}
          </nav>
          <div className="settings-window__body" ref={bodyRef}>
            <p className="map-sidebar__help settings-window__nomatch">{t('mapSidebar.settingsNoMatch')}</p>
            {searching
              ? [...meCats.map((c) => group(c, 'me', true)), ...mapCats.map((c) => group(c, 'map', true))]
              : cat && group(cat, tab, false)}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function useCloseSettings() {
  const setSettingsOpen = useMapStore((s) => s.setMapSettingsOpen);
  const setMapConfigOpen = useMapStore((s) => s.setMapConfigOpen);
  return () => { setSettingsOpen(false); setMapConfigOpen(false); };
}

/** Settings, opened on Your settings (the gear, the sidebar's Settings). */
export function SettingsWindow() {
  const initial = useMapStore((s) => s.settingsCategory);
  const initialQuery = useMapStore((s) => s.settingsQuery);
  const close = useCloseSettings();
  return <SettingsTabsWindow key={`me|${initial}|${initialQuery}`} tab="me" initial={initial} initialQuery={initialQuery} onClose={close} />;
}

/** Settings, opened on This map (Map settings in the map menu and sidebar).
 *  Settings the pilot can't change show read-only, with who can at the top. */
export function MapSettingsWindow() {
  const initial = useMapStore((s) => s.mapConfigCategory);
  const initialQuery = useMapStore((s) => s.mapConfigQuery);
  const close = useCloseSettings();
  return <SettingsTabsWindow key={`map|${initial}|${initialQuery}`} tab="map" initial={initial} initialQuery={initialQuery} onClose={close} />;
}
