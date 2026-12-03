import { useTranslation } from 'react-i18next';
import { Select } from './Select';
import { useMapStore } from '../../store/mapStore';
import { saveMapLayout, type MapLayoutPatch } from '../../utils/mapLayout';

export interface MapLayoutValue {
  placementPattern: '' | 'clockwise' | 'flower';
  placementDirection: 'east' | 'south' | 'west' | 'north';
  autoRedraw: boolean;
}

/**
 * A map's own layout for new systems -- each pilot's choice (the default),
 * clockwise or flower, its direction, and auto-redraw for flower maps.
 * Set on a map, it overrides every pilot's own placement setting there, so
 * a shared map lays out the same way whoever is flying. Used when creating
 * a map and in Map options.
 */
export function MapLayoutFields({ value, onChange, disabled }: {
  value: MapLayoutValue;
  onChange: (patch: Partial<MapLayoutValue>) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="map-layout-pattern">{t('mapSidebar.mapLayout')}</label>
        <Select
          id="map-layout-pattern"
          value={value.placementPattern || 'pilot'}
          disabled={disabled}
          onChange={(v) => {
            const p = v === 'pilot' ? '' : (v as 'clockwise' | 'flower');
            onChange(p === 'flower' ? { placementPattern: p } : { placementPattern: p, autoRedraw: false });
          }}
          options={[
            { value: 'pilot', label: t('mapSidebar.mapLayoutPilot') },
            { value: 'clockwise', label: t('mapSidebar.placementPatternOptions.clockwise') },
            { value: 'flower', label: t('mapSidebar.placementPatternOptions.flower') },
          ]}
        />
      </div>
      {value.placementPattern && (
        <div className="map-sidebar__row">
          <label className="map-sidebar__label" htmlFor="map-layout-dir">{t('mapSidebar.placement')}</label>
          <Select
            id="map-layout-dir"
            value={value.placementDirection}
            disabled={disabled}
            onChange={(v) => onChange({ placementDirection: v as MapLayoutValue['placementDirection'] })}
            options={[
              { value: 'east', label: t('mapSidebar.placementOptions.east') },
              { value: 'south', label: t('mapSidebar.placementOptions.south') },
              { value: 'west', label: t('mapSidebar.placementOptions.west') },
              { value: 'north', label: t('mapSidebar.placementOptions.north') },
            ]}
          />
        </div>
      )}
      {value.placementPattern === 'flower' && (
        <label className="map-sidebar__row map-sidebar__toggle-row">
          <span className="map-sidebar__label">{t('mapSidebar.autoRedraw')}</span>
          <input
            type="checkbox"
            className="map-sidebar__toggle-input"
            checked={value.autoRedraw}
            disabled={disabled}
            onChange={(e) => onChange({ autoRedraw: e.target.checked })}
          />
        </label>
      )}
      <div className="map-sidebar__hint">{t('mapSidebar.mapLayoutHint')}</div>
    </>
  );
}

/** Map options: the active map's layout, saved as it's changed. */
export function MapLayoutSettings() {
  const placementPattern = useMapStore((s) => s.map.placementPattern ?? '');
  const placementDirection = useMapStore((s) => s.map.placementDirection ?? 'east');
  const autoRedraw = useMapStore((s) => !!s.map.autoRedraw);
  return (
    <MapLayoutFields
      value={{ placementPattern, placementDirection, autoRedraw }}
      onChange={(patch: MapLayoutPatch) => { void saveMapLayout(patch); }}
    />
  );
}
