import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '../../utils/toastStore';
import { MAX_CUSTOM_THEMES } from '../../utils/themes';
import { currentLook, encodeLook, decodeLook, lookChanges, applyLook } from '../../utils/appearanceCode';

// Settings > Appearance: copy this client's whole look as a code, or paste
// one (or four EVE theme colours) to take on another's. A pasted code shows
// what it would change before anything is applied.
export function AppearanceCode() {
  const { t } = useTranslation();
  const [text, setText] = useState('');

  const look = text.trim() ? decodeLook(text) : null;
  const changes = look ? lookChanges(look) : [];
  // The preview opens below the field, often past the bottom of the settings
  // window: bring it (and Apply) into view.
  const previewRef = useRef<HTMLDivElement>(null);
  const hasPreview = changes.length > 0;
  useEffect(() => {
    if (!hasPreview) return;
    // After the paste has settled: the field scrolling its caret into view
    // would otherwise cut a scroll started now short.
    const id = requestAnimationFrame(() => previewRef.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(id);
  }, [hasPreview]);

  const copy = () => {
    if (!navigator.clipboard?.writeText) { toast.error(t('appearanceCode.copyFailed')); return; }
    navigator.clipboard.writeText(encodeLook(currentLook())).then(
      () => toast.info(t('appearanceCode.copied')),
      () => toast.error(t('appearanceCode.copyFailed')),
    );
  };

  const apply = () => {
    if (!look) return;
    const { themeApplied } = applyLook(look, t('appearanceCode.importedTheme'));
    setText('');
    if (themeApplied) toast.info(t('appearanceCode.applied'));
    else toast.info(t('appearanceCode.themeFull', { max: MAX_CUSTOM_THEMES }));
  };

  return (
    <div className="map-sidebar__field appearance-code">
      <span className="map-sidebar__label">{t('appearanceCode.title')}</span>
      <p className="map-sidebar__help">{t('appearanceCode.hint')}</p>
      <div className="appearance-code__row">
        <input className="map-sidebar__select" type="text" spellCheck={false} value={text}
          aria-label={t('appearanceCode.paste')} placeholder={t('appearanceCode.paste')}
          aria-invalid={!!text.trim() && !look}
          onChange={(e) => setText(e.target.value)} />
        <button type="button" className="btn btn--ghost" onClick={copy}>{t('appearanceCode.copy')}</button>
      </div>
      {text.trim() && !look && <p className="map-sidebar__help appearance-code__bad">{t('appearanceCode.bad')}</p>}
      {look && changes.length === 0 && <p className="map-sidebar__help">{t('appearanceCode.same')}</p>}
      {look && changes.length > 0 && (
        <div className="appearance-code__preview" ref={previewRef}>
          <p className="map-sidebar__help">
            {t('appearanceCode.changes', { list: changes.map((c) => t(`appearanceCode.fields.${c}`)).join(', ') })}
          </p>
          <div className="appearance-code__actions">
            <button type="button" className="btn btn--ghost" onClick={() => setText('')}>{t('appearanceCode.cancel')}</button>
            <button type="button" className="btn btn--primary" onClick={apply}>{t('appearanceCode.apply')}</button>
          </div>
        </div>
      )}
    </div>
  );
}
