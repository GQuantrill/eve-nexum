// Settings > Appearance: size, colours, markers and the map's background.
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../store/mapStore';
import { useUserSetting } from '../../hooks/useUserSetting';
import { Select } from '../../components/ui/Select';
import { toast } from '../../utils/toastStore';
import type { Density } from '../../utils/density';
import { seasonAt } from '../../utils/seasonal';
import { MAP_THEMES_KEY } from '../../utils/themes';
import { resolveColorHex } from '../../utils/cssVar';
import {
  MAP_BG_COLOR_KEY, MAP_BG_COLOR_DEFAULT, MAP_BG_THEME, GRID_COLOR_KEY, GRID_COLOR_AUTO,
  BG_FITS, useMapBgImage, setBgImage, clearBgImage, setBgFit, setBgDim, BgImageError, type BgFit,
  useOrgBackgrounds, shownBackground, BG_CHOICE_KEY, BG_CHOICE_DEFAULT,
} from '../../utils/mapBackground';
import {
  HOME_COLOR_KEY, HOME_COLOR_DEFAULT, HERE_COLOR_KEY, HERE_COLOR_DEFAULT, HERE_PULSE_KEY, HERE_PULSE_DEFAULT,
  HERE_PULSES, normalisePulse, safeColor, HOME_SHAPE_KEY, HOME_SHAPE_DEFAULT, HOME_SHAPES, normaliseHomeShape,
} from '../../utils/mapMarkers';
import { SeasonalToggle, SettingToggle } from '../parts';

export function FontSizeSetting() {
  const { t } = useTranslation();
  const uiZoom = useMapStore((s) => s.uiZoom);
  const setUiZoom = useMapStore((s) => s.setUiZoom);
  return (
    <div className="map-sidebar__row">
      <label className="map-sidebar__label" htmlFor="ui-zoom">{t('mapSidebar.fontSize')}</label>
      <div className="map-sidebar__zoom">
        <input id="ui-zoom" type="range" min={0.8} max={1.5} step={0.05} value={uiZoom} onChange={(e) => setUiZoom(parseFloat(e.target.value))} className="map-sidebar__zoom-slider" />
        <button type="button" className="map-sidebar__zoom-value" onClick={() => setUiZoom(1)} title={t('mapSidebar.resetZoom')}>
          {Math.round(uiZoom * 100)}%
        </button>
      </div>
    </div>
  );
}

export function DensitySetting() {
  const { t } = useTranslation();
  const [density, setDensity] = useUserSetting<Density>('nexum.ui.density', 'comfortable');
  return (
    <>
      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="ui-density">{t('mapSidebar.density')}</label>
        <Select id="ui-density" value={density} onChange={(v) => setDensity(v as Density)} options={[
          { value: 'comfortable', label: t('mapSidebar.densityOptions.comfortable') },
          { value: 'compact',     label: t('mapSidebar.densityOptions.compact') },
          { value: 'dense',       label: t('mapSidebar.densityOptions.dense') },
        ]} />
      </div>
      <div className="map-sidebar__hint">{t('mapSidebar.densityHint')}</div>
    </>
  );
}

export function ShowMapThemesSetting() {
  const { t } = useTranslation();
  return (
    <>
      <SettingToggle settingKey={MAP_THEMES_KEY} label={t('mapSidebar.mapTheme.toggle')} />
      <div className="map-sidebar__hint">{t('mapSidebar.mapTheme.toggleHint')}</div>
    </>
  );
}

/** Only in season (utils/seasonal.ts); on by default. */
export function SeasonalSetting() {
  const { t } = useTranslation();
  const season = seasonAt(new Date());
  if (!season) return null;
  return (
    <>
      <SeasonalToggle label={t('mapSidebar.seasonal')} />
      <div className="map-sidebar__hint">{t(season === 'halloween' ? 'mapSidebar.seasonalHintHalloween' : 'mapSidebar.seasonalHint')}</div>
    </>
  );
}

export function ColourVisionSetting() {
  const { t } = useTranslation();
  const [colorVision, setColorVision] = useUserSetting<string>('nexum.a11y.colorVision', 'off');
  return (
    <div className="map-sidebar__row">
      <label className="map-sidebar__label" htmlFor="color-vision">{t('mapSidebar.colorVision')}</label>
      <Select id="color-vision" value={colorVision} onChange={(v) => setColorVision(v)} options={[
        { value: 'off', label: t('mapSidebar.colorVisionOptions.off') },
        { value: 'deuteranopia', label: t('mapSidebar.colorVisionOptions.deuteranopia') },
        { value: 'protanopia', label: t('mapSidebar.colorVisionOptions.protanopia') },
        { value: 'tritanopia', label: t('mapSidebar.colorVisionOptions.tritanopia') },
      ]} />
    </div>
  );
}

function ColourRow({ id, label, value, set, def, reset, resolve = false }: {
  id: string; label: string; value: string; set: (v: string) => void;
  /** What an unset value paints. */
  def: string;
  /** The value Reset goes back to (shown only when different). */
  reset: string;
  /** Resolve a theme colour (var(...)) to the hex it paints. */
  resolve?: boolean;
}) {
  const { t } = useTranslation();
  const color = resolve ? resolveColorHex(safeColor(value, def), '#0b0e16') : safeColor(value, def);
  return (
    <div className="map-sidebar__row">
      <label className="map-sidebar__label" htmlFor={id}>{label}</label>
      <div className="map-sidebar__color">
        {value !== reset && (
          <button type="button" className="map-sidebar__zoom-value" onClick={() => set(reset)}>
            {t('mapSidebar.resetColor')}
          </button>
        )}
        <label className="map-sidebar__swatch" style={{ background: color }}>
          <input id={id} type="color" value={color} onChange={(e) => set(e.target.value)} />
        </label>
      </div>
    </div>
  );
}

/** Your home system's outline: colour and shape. */
export function HomeMarkerSetting() {
  const { t } = useTranslation();
  const [homeColor, setHomeColor] = useUserSetting<string>(HOME_COLOR_KEY, HOME_COLOR_DEFAULT);
  const [homeShape, setHomeShape] = useUserSetting<string>(HOME_SHAPE_KEY, HOME_SHAPE_DEFAULT);
  return (
    <>
      <ColourRow id="home-color" label={t('mapSidebar.homeColor')} value={homeColor} set={setHomeColor} def={HOME_COLOR_DEFAULT} reset={HOME_COLOR_DEFAULT} />
      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="home-shape">{t('mapSidebar.homeShape')}</label>
        <Select id="home-shape" value={normaliseHomeShape(homeShape)} onChange={(v) => setHomeShape(v)}
          options={HOME_SHAPES.map((sh) => ({ value: sh, label: t(`mapSidebar.homeShapes.${sh}`) }))} />
      </div>
    </>
  );
}

/** You-are-here: colour and pulse. */
export function HereMarkerSetting() {
  const { t } = useTranslation();
  const [hereColor, setHereColor] = useUserSetting<string>(HERE_COLOR_KEY, HERE_COLOR_DEFAULT);
  const [herePulse, setHerePulse] = useUserSetting<string>(HERE_PULSE_KEY, HERE_PULSE_DEFAULT);
  return (
    <>
      <ColourRow id="here-color" label={t('mapSidebar.hereColor')} value={hereColor} set={setHereColor} def={HERE_COLOR_DEFAULT} reset={HERE_COLOR_DEFAULT} />
      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="here-pulse">{t('mapSidebar.herePulse')}</label>
        <Select id="here-pulse" value={normalisePulse(herePulse)} onChange={(v) => setHerePulse(v)}
          options={HERE_PULSES.map((p) => ({ value: p, label: t(`mapSidebar.herePulseOptions.${p}`) }))} />
      </div>
    </>
  );
}

/** The map's background colour and the grid's colour ('' follows the theme). */
export function MapColoursSetting() {
  const { t } = useTranslation();
  const [mapBgColor, setMapBgColor] = useUserSetting<string>(MAP_BG_COLOR_KEY, MAP_BG_COLOR_DEFAULT);
  const [gridColor, setGridColor] = useUserSetting<string>(GRID_COLOR_KEY, '');
  return (
    <>
      <ColourRow id="map-bg-color" label={t('mapSidebar.mapBgColor')} value={mapBgColor} set={setMapBgColor} def={MAP_BG_THEME} reset={MAP_BG_COLOR_DEFAULT} resolve />
      <ColourRow id="grid-color" label={t('mapSidebar.gridColor')} value={gridColor} set={setGridColor} def={GRID_COLOR_AUTO.lines} reset="" resolve />
    </>
  );
}

/** The corp or alliance background pictures on offer, your own picture, and
 *  how a shown picture fits and dims. */
export function BackgroundSetting() {
  const { t } = useTranslation();
  const bgImage = useMapBgImage();
  const orgBackgrounds = useOrgBackgrounds();
  const [bgChoice, setBgChoice] = useUserSetting<string>(BG_CHOICE_KEY, BG_CHOICE_DEFAULT);
  const anyBgShown = !!shownBackground(bgImage.url, bgChoice, orgBackgrounds.backgrounds);
  const orgBgName = (b: { name: string }, i: number) => b.name || t('mapSidebar.orgBgUnnamed', { n: i + 1 });
  const orgDefaultBg = orgBackgrounds.backgrounds.findIndex((b) => b.isDefault);
  const bgFileRef = useRef<HTMLInputElement>(null);
  const pickBgImage = (file: File | undefined) => {
    if (!file) return;
    setBgImage(file).catch((err: unknown) => {
      toast.error(t(err instanceof BgImageError && err.reason === 'tooBig' ? 'mapSidebar.bgImageTooBig' : 'mapSidebar.bgImageFailed'));
    });
  };
  return (
    <>
      {orgBackgrounds.backgrounds.length > 0 && (
        <>
          <div className="map-sidebar__row">
            <label className="map-sidebar__label" htmlFor="org-bg">{t('mapSidebar.orgBg')}</label>
            <Select id="org-bg"
              value={bgChoice === 'none' || orgBackgrounds.backgrounds.some((b) => b.id === bgChoice) ? bgChoice : 'default'}
              onChange={(v) => setBgChoice(v)} options={[
                { value: 'default', label: orgDefaultBg >= 0
                  ? t('mapSidebar.orgBgDefaultNamed', { name: orgBgName(orgBackgrounds.backgrounds[orgDefaultBg], orgDefaultBg) })
                  : t('mapSidebar.orgBgDefaultNone') },
                ...orgBackgrounds.backgrounds.map((b, i) => ({ value: b.id, label: orgBgName(b, i) })),
                { value: 'none', label: t('mapSidebar.orgBgNone') },
              ]} />
          </div>
          {bgImage.url && <p className="map-sidebar__help">{t('mapSidebar.orgBgOverridden')}</p>}
        </>
      )}
      <div className="map-sidebar__row">
        <label className="map-sidebar__label">{t('mapSidebar.bgImage')}</label>
        <div className="map-sidebar__color">
          {bgImage.url && (
            <button type="button" className="map-sidebar__zoom-value" onClick={() => void clearBgImage()}>
              {t('mapSidebar.bgImageRemove')}
            </button>
          )}
          <button type="button" className="map-sidebar__zoom-value" onClick={() => bgFileRef.current?.click()}>
            {t(bgImage.url ? 'mapSidebar.bgImageChange' : 'mapSidebar.bgImageChoose')}
          </button>
          <input ref={bgFileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden
            onChange={(e) => { pickBgImage(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
      </div>
      <p className="map-sidebar__help">{t('mapSidebar.bgImageHint')}</p>
      {anyBgShown && (
        <>
          <div className="map-sidebar__row">
            <label className="map-sidebar__label" htmlFor="bg-fit">{t('mapSidebar.bgImageFit')}</label>
            <Select id="bg-fit" value={bgImage.fit} onChange={(v) => setBgFit(v as BgFit)}
              options={BG_FITS.map((f) => ({ value: f, label: t(`mapSidebar.bgFitOptions.${f}`) }))} />
          </div>
          <div className="map-sidebar__row">
            <label className="map-sidebar__label" htmlFor="bg-dim">{t('mapSidebar.bgImageDim', { pct: bgImage.dim })}</label>
            <input id="bg-dim" type="range" min={0} max={90} step={5} value={bgImage.dim}
              onChange={(e) => setBgDim(parseInt(e.target.value, 10))} className="map-sidebar__zoom-slider" />
          </div>
        </>
      )}
    </>
  );
}
