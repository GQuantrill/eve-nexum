import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FireIcon } from '../../icons';
import { useUserSetting } from '../../hooks/useUserSetting';
import { useClickOutside } from '../../hooks/useClickOutside';
import { HEAT_METRICS, type HeatMetric } from '../../utils/heatmap';
import { HEAT_PILOT_KEY, sanitiseHeatPilot, type WatchedPilot } from '../../utils/pilotWatch';
import { Select } from './Select';
import { useEscapeClose } from '../../hooks/useEscapeClose';

/**
 * Toolbar heatmap control: an icon button that opens a small horizontal popover
 * with the heatmap-type selector and (when a metric is active) the intensity
 * slider. Backs the same settings the map reads (nexum.map.heatmap /
 * heatIntensity), so it's just a relocation of the old Map Options control.
 */
export function HeatmapMenu() {
  const { t } = useTranslation();
  const [metric, setMetric]       = useUserSetting<HeatMetric>('nexum.map.heatmap', 'none');
  const [intensity, setIntensity] = useUserSetting<number>('nexum.map.heatIntensity', 1);
  const [heatPilotRaw] = useUserSetting<WatchedPilot | null>(HEAT_PILOT_KEY, null);
  const heatPilot = sanitiseHeatPilot(heatPilotRaw);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useClickOutside(open, wrapRef, () => setOpen(false));
  useEscapeClose(() => setOpen(false), open);

  const active = metric !== 'none';

  return (
    <div className="heatmap-menu" ref={wrapRef} data-tour="heatmap">
      <button
        type="button"
        className={`toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent${active ? ' toolbar__toggle--on' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-pressed={active}
        aria-expanded={open}
        data-tooltip={t('mapSidebar.heatmap')}
        aria-label={t('mapSidebar.heatmap')}
      >
        <FireIcon size={18} weight="regular" />
      </button>
      {open && (
        // Own the pointer inside the popover so dragging the intensity slider
        // (or the select / reset) isn't read as a reorder by the surrounding
        // dnd-kit sortable toolbar item.
        <div
          className="heatmap-menu__pop"
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <label className="heatmap-menu__label" htmlFor="heatmap-metric-tb">{t('mapSidebar.heatmap')}</label>
          <Select
            id="heatmap-metric-tb"
            value={metric}
            onChange={(v) => setMetric(v as HeatMetric)}
            options={HEAT_METRICS.map((m) => ({ value: m, label: t(`mapSidebar.heatmapOptions.${m}`) }))}
          />
          {metric === 'pilot' && (
            <span className="heatmap-menu__note">
              {heatPilot ? t('pilots.heatShowing', { name: heatPilot.name }) : t('pilots.heatPick')}
            </span>
          )}
          {active && (
            <>
              <label className="heatmap-menu__label" htmlFor="heatmap-intensity-tb">{t('mapSidebar.heatIntensity')}</label>
              <input
                id="heatmap-intensity-tb"
                type="range"
                min={0.25}
                max={3}
                step={0.25}
                value={intensity}
                onChange={(e) => setIntensity(parseFloat(e.target.value))}
                className="heatmap-menu__slider"
              />
              <button
                type="button"
                className="heatmap-menu__value"
                onClick={() => setIntensity(1)}
                title={t('mapSidebar.resetIntensity')}
              >
                {Math.round(intensity * 100)}%
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
