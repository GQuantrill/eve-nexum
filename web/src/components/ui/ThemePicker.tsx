import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserSetting, readUserSetting } from '../../hooks/useUserSetting';
import { toast } from '../../utils/toastStore';
import {
  THEMES, THEME_KEY, THEME_DEFAULT, CUSTOM_THEMES_KEY, THEME_INTENSITY_KEY, THEME_INTENSITY_DEFAULT,
  THEME_INTENSITY_MIN, THEME_INTENSITY_MAX, normaliseIntensity, MAX_CUSTOM_THEMES, MAX_THEME_NAME, MAX_BG_LUMINANCE,
  SEED_KEYS, type ThemeSeeds, type CustomTheme,
  parseCustomThemes, normaliseTheme, customThemeValue, newCustomThemeId, seedsOf, applySeeds, applyTheme, luminance,
  formatEveTheme, parseEveTheme,
} from '../../utils/themes';

// Settings > Appearance: the presets, the pilot's own themes, and the editor
// that makes them (four colours, previewed live on the whole app). The four
// colours are EVE's own, in its order, so a theme copied in EVE pastes
// straight in, and one made here copies back out the same way.

function Swatches({ seeds }: { seeds: ThemeSeeds }) {
  return (
    <span className="theme-picker__swatches" aria-hidden="true">
      {SEED_KEYS.map((k) => <span key={k} className="theme-picker__swatch" style={{ background: seeds[k] }} />)}
    </span>
  );
}

interface Draft { id: string | null; name: string; seeds: ThemeSeeds; importing?: boolean }

export function ThemePicker() {
  const { t } = useTranslation();
  const [theme, setTheme] = useUserSetting<string>(THEME_KEY, THEME_DEFAULT);
  const [stored, setStored] = useUserSetting<unknown>(CUSTOM_THEMES_KEY, []);
  const [intensitySetting, setIntensity] = useUserSetting<number>(THEME_INTENSITY_KEY, THEME_INTENSITY_DEFAULT);
  const intensity = normaliseIntensity(intensitySetting);
  const customs = parseCustomThemes(stored);
  const chosen = normaliseTheme(theme, customs);
  const [draft, setDraft] = useState<Draft | null>(null);
  // The EVE colours field while it's being typed in; null shows the draft's.
  const [eveText, setEveText] = useState<string | null>(null);

  // Preview the draft on the whole app while it's open; put the saved theme
  // back when it closes (saved or not).
  useEffect(() => {
    if (!draft) return;
    applySeeds(draft.seeds);
  }, [draft]);
  // Settings closed mid-edit: the preview mustn't outlive it.
  useEffect(() => () => applyTheme(
    readUserSetting<string>(THEME_KEY, THEME_DEFAULT),
    parseCustomThemes(readUserSetting<unknown>(CUSTOM_THEMES_KEY, [])),
    readUserSetting<number>(THEME_INTENSITY_KEY, THEME_INTENSITY_DEFAULT),
  ), []);
  const close = () => {
    setDraft(null);
    setEveText(null);
    applyTheme(theme, customs, intensity);
  };

  const tooLight = !!draft && luminance(draft.seeds.bg) > MAX_BG_LUMINANCE;
  const save = () => {
    if (!draft || tooLight) return;
    const name = draft.name.trim().slice(0, MAX_THEME_NAME);
    const id = draft.id ?? newCustomThemeId();
    const next: CustomTheme[] = draft.id
      ? customs.map((c) => (c.id === draft.id ? { id, name, seeds: draft.seeds } : c))
      : [...customs, { id, name, seeds: draft.seeds }];
    setStored(next);
    setTheme(customThemeValue(id));
    setDraft(null);
    setEveText(null);
    applyTheme(customThemeValue(id), next, intensity);
  };
  const remove = (c: CustomTheme) => {
    const next = customs.filter((x) => x.id !== c.id);
    setStored(next);
    if (chosen === customThemeValue(c.id)) setTheme(THEME_DEFAULT);
  };
  const onEveText = (text: string) => {
    if (!draft) return;
    setEveText(text);
    const seeds = parseEveTheme(text);
    if (seeds) setDraft({ ...draft, seeds });
  };
  const copyEve = () => {
    if (!draft) return;
    const text = formatEveTheme(draft.seeds);
    void navigator.clipboard?.writeText(text).then(
      () => toast.info(t('mapSidebar.themeEditor.copied')),
      () => toast.error(t('mapSidebar.themeEditor.copyFailed')),
    );
  };
  const eveBad = eveText !== null && eveText.trim() !== '' && !parseEveTheme(eveText);
  const nameOf = (c: CustomTheme) => c.name || t('mapSidebar.themeEditor.untitled');

  return (
    <div className="map-sidebar__field">
      <span className="map-sidebar__label">{t('mapSidebar.theme')}</span>
      <div className="theme-picker" role="radiogroup" aria-label={t('mapSidebar.theme')}>
        {THEMES.map((th) => (
          <button key={th.id} type="button" role="radio" aria-checked={chosen === th.id}
            className={`theme-picker__row${chosen === th.id ? ' theme-picker__row--on' : ''}`}
            onClick={() => setTheme(th.id)}>
            <Swatches seeds={th.seeds} />
            {t(`mapSidebar.themes.${th.id}`)}
          </button>
        ))}
        {customs.length > 0 && <span className="theme-picker__heading">{t('mapSidebar.themeEditor.custom')}</span>}
        {customs.map((c) => (
          <div key={c.id} className={`theme-picker__row theme-picker__row--custom${chosen === customThemeValue(c.id) ? ' theme-picker__row--on' : ''}`}>
            <button type="button" role="radio" aria-checked={chosen === customThemeValue(c.id)}
              className="theme-picker__pick" onClick={() => setTheme(customThemeValue(c.id))}>
              <Swatches seeds={c.seeds} />
              {nameOf(c)}
            </button>
            <button type="button" className="map-sidebar__zoom-value" onClick={() => setDraft({ id: c.id, name: c.name, seeds: { ...c.seeds } })}>
              {t('mapSidebar.themeEditor.edit')}
            </button>
            <button type="button" className="map-sidebar__zoom-value" onClick={() => remove(c)}>
              {t('mapSidebar.themeEditor.delete')}
            </button>
          </div>
        ))}
      </div>

      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="theme-intensity">{t('mapSidebar.themeIntensity', { pct: intensity })}</label>
        <div className="map-sidebar__color">
          {intensity !== THEME_INTENSITY_DEFAULT && (
            <button type="button" className="map-sidebar__zoom-value" onClick={() => setIntensity(THEME_INTENSITY_DEFAULT)}>
              {t('mapSidebar.resetColor')}
            </button>
          )}
          <input id="theme-intensity" type="range" min={THEME_INTENSITY_MIN} max={THEME_INTENSITY_MAX} step={10}
            value={intensity} onChange={(e) => setIntensity(parseInt(e.target.value, 10))} className="map-sidebar__zoom-slider" />
        </div>
      </div>

      {draft ? (
        <div className="theme-editor">
          <div className="map-sidebar__row">
            <label className="map-sidebar__label" htmlFor="theme-name">{t('mapSidebar.themeEditor.name')}</label>
            <input id="theme-name" className="map-sidebar__select" type="text" maxLength={MAX_THEME_NAME}
              value={draft.name} placeholder={t('mapSidebar.themeEditor.untitled')}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </div>
          {SEED_KEYS.map((k) => (
            <div key={k} className="map-sidebar__row">
              <label className="map-sidebar__label" htmlFor={`theme-seed-${k}`}>{t(`mapSidebar.themeEditor.seeds.${k}`)}</label>
              <label className="map-sidebar__swatch" style={{ background: draft.seeds[k] }}>
                <input id={`theme-seed-${k}`} type="color" value={draft.seeds[k]}
                  onChange={(e) => { setEveText(null); setDraft({ ...draft, seeds: { ...draft.seeds, [k]: e.target.value } }); }} />
              </label>
            </div>
          ))}
          <div className="map-sidebar__row">
            <label className="map-sidebar__label" htmlFor="theme-eve">{t('mapSidebar.themeEditor.eve')}</label>
            <div className="theme-editor__eve">
              <input id="theme-eve" className="map-sidebar__select" type="text" spellCheck={false}
                autoFocus={draft.importing} aria-invalid={eveBad}
                value={eveText ?? (draft.importing ? '' : formatEveTheme(draft.seeds))}
                placeholder="#FFE500,#FFFC00,#00000A,#804719"
                onChange={(e) => onEveText(e.target.value)}
                onFocus={(e) => e.target.select()} />
              <button type="button" className="map-sidebar__zoom-value" onClick={copyEve}>{t('mapSidebar.themeEditor.copy')}</button>
            </div>
          </div>
          <p className="map-sidebar__help">{t(eveBad ? 'mapSidebar.themeEditor.eveBad' : 'mapSidebar.themeEditor.eveHint')}</p>
          <p className="map-sidebar__help">{t(tooLight ? 'mapSidebar.themeEditor.tooLight' : 'mapSidebar.themeEditor.hint')}</p>
          <div className="theme-editor__actions">
            <button type="button" className="btn btn--ghost" onClick={close}>{t('mapSidebar.themeEditor.cancel')}</button>
            <button type="button" className="btn btn--primary" disabled={tooLight} onClick={save}>{t('mapSidebar.themeEditor.save')}</button>
          </div>
        </div>
      ) : customs.length < MAX_CUSTOM_THEMES ? (
        <div className="theme-picker__create">
          <button type="button" className="btn btn--ghost"
            onClick={() => setDraft({ id: null, name: '', seeds: seedsOf(theme, customs) })}>
            {t('mapSidebar.themeEditor.create')}
          </button>
          <button type="button" className="btn btn--ghost"
            onClick={() => setDraft({ id: null, name: '', seeds: seedsOf(theme, customs), importing: true })}>
            {t('mapSidebar.themeEditor.import')}
          </button>
        </div>
      ) : (
        <p className="map-sidebar__help">{t('mapSidebar.themeEditor.limit', { max: MAX_CUSTOM_THEMES })}</p>
      )}
    </div>
  );
}
