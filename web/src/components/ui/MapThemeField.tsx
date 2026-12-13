import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../store/mapStore';
import { useUserSetting } from '../../hooks/useUserSetting';
import { api } from '../../api/client';
import { toast } from '../../utils/toastStore';
import {
  THEMES, CUSTOM_THEMES_KEY, MAP_THEMES_KEY, SEED_KEYS, parseCustomThemes, parseMapTheme, useOrgTheme,
  type ThemeSeeds, type MapTheme,
} from '../../utils/themes';
import { Select } from './Select';
import { Swatches } from './ThemePicker';

// Map settings > Map colours: a colour theme for the open map, which everyone
// on it sees ahead of their own theme, so maps are easy to tell apart. Picked
// from the presets, the org's theme and the picker's own themes; the map keeps
// the colours themselves, so deleting a theme later doesn't change the map.

const sameSeeds = (a: ThemeSeeds, b: ThemeSeeds) => SEED_KEYS.every((k) => a[k].toLowerCase() === b[k].toLowerCase());

export function MapThemeField() {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const current = parseMapTheme(map.theme);
  const orgTheme = useOrgTheme();
  const [stored] = useUserSetting<unknown>(CUSTOM_THEMES_KEY, []);
  const customs = parseCustomThemes(stored);
  const [mapThemesOn] = useUserSetting<boolean>(MAP_THEMES_KEY, true);
  const [saving, setSaving] = useState(false);

  const choices: { value: string; theme: MapTheme }[] = [
    ...(orgTheme ? [{ value: 'org', theme: { name: orgTheme.name || t(`mapSidebar.orgTheme.${orgTheme.scope}`), seeds: orgTheme.seeds } }] : []),
    ...THEMES.map((th) => ({ value: th.id, theme: { name: t(`mapSidebar.themes.${th.id}`), seeds: th.seeds } })),
    ...customs.map((c) => ({ value: `custom:${c.id}`, theme: { name: c.name || t('mapSidebar.themeEditor.untitled'), seeds: c.seeds } })),
  ];
  // The map's colours may be a theme this pilot doesn't have (someone else's
  // own): then it is listed by itself, as it is.
  const match = current ? choices.find((c) => sameSeeds(c.theme.seeds, current.seeds)) : undefined;
  const value = !current ? '' : match ? match.value : 'map';
  const options = [
    { value: '', label: t('mapSidebar.mapTheme.none') },
    ...(current && !match ? [{ value: 'map', label: <><Swatches seeds={current.seeds} /> {current.name || t('mapSidebar.themeEditor.untitled')}</>, text: current.name }] : []),
    ...choices.map((c) => ({ value: c.value, label: <><Swatches seeds={c.theme.seeds} /> {c.theme.name}</>, text: c.theme.name })),
  ];

  function setInStore(theme: MapTheme | null) {
    useMapStore.setState((s) => ({
      map: { ...s.map, theme },
      maps: s.maps.map((m) => (m.id === map.id ? { ...m, theme } : m)),
    }));
  }

  async function pick(v: string) {
    if (v === value || v === 'map') return;
    const next = v === '' ? null : choices.find((c) => c.value === v)?.theme ?? null;
    const before = current;
    setSaving(true);
    setInStore(next);
    try {
      await api(`/api/maps/${map.id}`, { method: 'PATCH', body: JSON.stringify({ theme: next }) });
    } catch (e) {
      setInStore(before);
      toast.error(e instanceof Error ? e.message : t('mapSidebar.updateSettingFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="map-sidebar__field">
      <label className="map-sidebar__label" htmlFor="map-theme">{t('mapSidebar.mapTheme.label')}</label>
      <Select id="map-theme" value={value} onChange={(v) => void pick(v)} options={options} disabled={saving} />
      <div className="map-sidebar__hint">
        {t(mapThemesOn ? 'mapSidebar.mapTheme.hint' : 'mapSidebar.mapTheme.hintOff')}
      </div>
    </div>
  );
}
