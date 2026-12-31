import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { XIcon } from '../../icons';
import { useMapStore } from '../../store/mapStore';
import { FILTER_SIG_TYPES, FILTER_ANOM_TYPES, contentFilterActive, systemMatchesContent } from '../../utils/contentMatch';
import { SPACE_VIEWS } from '../../utils/spaceView';
import { SHIP_VIEWS } from '../../utils/chainReach';
import { useMapReach } from '../../hooks/useMapReach';
import { useMissingStatics } from '../../hooks/useMissingStatics';
import { HelpTip } from './HelpTip';

const COLLAPSE_HOURS = [0, 1, 4, 12, 24];

// Map-wide content filter: tick the sig / anomaly types (or type a site name)
// you're looking for; matching systems stay lit and the rest fade out.
export function ContentFilterBlock() {
  const { t } = useTranslation();
  const filter = useMapStore((s) => s.contentFilter);
  const setContentFilter = useMapStore((s) => s.setContentFilter);
  const clearContentFilter = useMapStore((s) => s.clearContentFilter);
  const systems = useMapStore((s) => s.map.systems);
  const contentBySystem = useMapStore((s) => s.contentBySystem);
  const undivedWhBySystem = useMapStore((s) => s.undivedWhBySystem);
  const missingStatics = useMissingStatics();
  const spaceView = useMapStore((s) => s.spaceView);
  const setSpaceView = useMapStore((s) => s.setSpaceView);
  const shipView = useMapStore((s) => s.shipView);
  const setShipView = useMapStore((s) => s.setShipView);
  const shipReach = useMapReach();
  const collapseHours = useMapStore((s) => s.collapseHours);
  const scanAgeView = useMapStore((s) => s.scanAgeView);
  const setScanAgeView = useMapStore((s) => s.setScanAgeView);
  const setCollapseHours = useMapStore((s) => s.setCollapseHours);
  const nameOf = (id: string) => { const x = systems.find((y) => y.id === id); return x ? (x.alias || x.name) : '?'; };

  const active = contentFilterActive(filter);
  const matchCount = useMemo(
    () => (active
      ? systems.filter((sys) => systemMatchesContent(
          contentBySystem[sys.id], filter, (undivedWhBySystem[sys.id]?.length ?? 0) > 0, !!missingStatics[sys.id],
        )).length
      : 0),
    [active, systems, contentBySystem, undivedWhBySystem, missingStatics, filter],
  );

  function toggle(kind: 'sigTypes' | 'anomTypes', value: string) {
    const cur = filter[kind];
    setContentFilter({ [kind]: cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value] });
  }

  return (
    <div className="content-filter">
      <div className="map-sidebar__label">{t('contentFilter.space.label')}<HelpTip text={t('contentFilter.space.hint')} /></div>
      <div className="content-filter__chips" role="group" aria-label={t('contentFilter.space.label')}>
        {SPACE_VIEWS.map((v) => (
          <button
            key={v}
            type="button"
            className={`sig-filter-chip${spaceView === v ? ' sig-filter-chip--active' : ''}`}
            aria-pressed={spaceView === v}
            onClick={() => setSpaceView(v)}
          >
            {t(`contentFilter.space.${v}`)}
          </button>
        ))}
      </div>

      <div className="map-sidebar__label">{t('contentFilter.ship.label')}<HelpTip text={t('contentFilter.ship.hint')} /></div>
      <div className="content-filter__chips" role="group" aria-label={t('contentFilter.ship.label')}>
        {SHIP_VIEWS.map((v) => (
          <button
            key={v}
            type="button"
            className={`sig-filter-chip${shipView === v ? ' sig-filter-chip--active' : ''}`}
            aria-pressed={shipView === v}
            onClick={() => setShipView(v)}
          >
            {t(`contentFilter.ship.${v}`)}
          </button>
        ))}
      </div>

      <div className="map-sidebar__label">{t('contentFilter.collapse.label')}<HelpTip text={t('contentFilter.collapse.hint')} /></div>
      <div className="content-filter__chips" role="group" aria-label={t('contentFilter.collapse.label')}>
        {COLLAPSE_HOURS.map((h) => (
          <button
            key={h}
            type="button"
            className={`sig-filter-chip${collapseHours === h ? ' sig-filter-chip--active' : ''}`}
            aria-pressed={collapseHours === h}
            onClick={() => setCollapseHours(h)}
          >
            {h === 0 ? t('contentFilter.collapse.off') : t('contentFilter.collapse.in', { h })}
          </button>
        ))}
      </div>

      {/* Not help but what is happening now, so it stays in view. */}
      {(shipView !== 'any' || collapseHours > 0) && shipReach && !shipReach.reach && (
        <div className="map-sidebar__hint">{t('contentFilter.ship.hintAway')}</div>
      )}
      {collapseHours > 0 && shipReach?.reach && (
        <div className="map-sidebar__hint content-filter__exits">
          {shipReach.lostExits.length === 0
            ? t('contentFilter.collapse.noLoss', { h: collapseHours })
            : t('contentFilter.collapse.lost', { h: collapseHours, list: shipReach.lostExits.slice(0, 6).map(nameOf).join(', ') + (shipReach.lostExits.length > 6 ? ' …' : '') })}
          {' '}
          {shipReach.keptExits.length === 0
            ? t('contentFilter.collapse.noneKept')
            : t('contentFilter.collapse.kept', { list: shipReach.keptExits.slice(0, 6).map(nameOf).join(', ') + (shipReach.keptExits.length > 6 ? ' …' : '') })}
        </div>
      )}


      <div className="map-sidebar__label">{t('contentFilter.sigs')}<HelpTip text={t('contentFilter.hint')} /></div>
      <div className="content-filter__chips">
        {FILTER_SIG_TYPES.map((st) => (
          <button
            key={st}
            type="button"
            className={`sig-filter-chip${filter.sigTypes.includes(st) ? ' sig-filter-chip--active' : ''}`}
            aria-pressed={filter.sigTypes.includes(st)}
            // "Wormhole" here is any hole sig, which nearly every chain system
            // has; easy to mistake for "Unexplored" below, so say which is which.
            data-tooltip={st === 'wormhole' ? t('contentFilter.wormholeTip') : undefined}
            onClick={() => toggle('sigTypes', st)}
          >
            {t(`sigType.${st}`)}
          </button>
        ))}
      </div>

      <div className="map-sidebar__label">{t('contentFilter.anoms')}</div>
      <div className="content-filter__chips">
        {FILTER_ANOM_TYPES.map((at) => (
          <button
            key={at}
            type="button"
            className={`sig-filter-chip${filter.anomTypes.includes(at) ? ' sig-filter-chip--active' : ''}`}
            aria-pressed={filter.anomTypes.includes(at)}
            onClick={() => toggle('anomTypes', at)}
          >
            {t(`anomType.${at}`)}
          </button>
        ))}
      </div>

      <div className="map-sidebar__label">{t('contentFilter.holes')}</div>
      <div className="content-filter__chips">
        <button
          type="button"
          className={`sig-filter-chip${filter.undivedWh ? ' sig-filter-chip--active' : ''}`}
          aria-pressed={filter.undivedWh}
          data-tooltip={t('contentFilter.undivedWhTip')}
          onClick={() => setContentFilter({ undivedWh: !filter.undivedWh })}
        >
          {t('contentFilter.undivedWh')}
        </button>
        <button
          type="button"
          className={`sig-filter-chip${filter.missingStatics ? ' sig-filter-chip--active' : ''}`}
          aria-pressed={filter.missingStatics}
          data-tooltip={t('contentFilter.missingStaticsTip')}
          onClick={() => setContentFilter({ missingStatics: !filter.missingStatics })}
        >
          {t('contentFilter.missingStatics')}
        </button>
        <button
          type="button"
          className={`sig-filter-chip${scanAgeView ? ' sig-filter-chip--active' : ''}`}
          aria-pressed={scanAgeView}
          data-tooltip={t('contentFilter.scanAgeTip')}
          onClick={() => setScanAgeView(!scanAgeView)}
        >
          {t('contentFilter.scanAge')}
        </button>
      </div>

      <input
        type="text"
        className="content-filter__name"
        value={filter.nameQuery}
        maxLength={60}
        onChange={(e) => setContentFilter({ nameQuery: e.target.value })}
        placeholder={t('contentFilter.namePlaceholder')}
        spellCheck={false}
      />

      {active && (
        <div className="content-filter__footer">
          <span className="content-filter__count">{t('contentFilter.matchCount', { count: matchCount })}</span>
          <button type="button" className="content-filter__clear" onClick={clearContentFilter}>
            <XIcon size={12} weight="bold" /> {t('contentFilter.clear')}
          </button>
        </div>
      )}
    </div>
  );
}
