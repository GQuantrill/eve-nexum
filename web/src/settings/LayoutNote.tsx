import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { useUserSetting, hasChosenUserSetting, isHydrated } from '../hooks/useUserSetting';
import { TOUR_SEEN_KEY, useTour } from '../utils/tour';
import { UI_LAYOUT_KEY, LAYOUT_NOTE_KEY, defaultLayoutFor, useUiLayout } from './layout';

/**
 * Picks the layout for a pilot who has never chosen one (new pilots get the
 * new layout, everyone else classic), then, on classic, shows a one-time note
 * inviting them to try the new one. Either answer closes it for good; the
 * switch stays at the top of Settings.
 */
export function LayoutNote() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [layout, setLayout] = useUiLayout();
  const [noteSeen, setNoteSeen] = useUserSetting<boolean>(LAYOUT_NOTE_KEY, false);
  const [tourSeen] = useUserSetting<boolean>(TOUR_SEEN_KEY, false);
  const tourOpen = useTour((s) => s.open);
  const decided = useRef(false);
  const [ready, setReady] = useState(false);

  // Once per load, as soon as the pilot's own settings are in.
  useEffect(() => {
    if (decided.current || !user || !isHydrated()) return;
    decided.current = true;
    if (!hasChosenUserSetting(UI_LAYOUT_KEY)) {
      const pick = defaultLayoutFor(user.firstSeenAt, tourSeen);
      setLayout(pick);
      // A new pilot starts on the new layout: nothing to invite them to.
      if (pick === 'new') setNoteSeen(true);
    }
  }, [user, tourSeen, setLayout, setNoteSeen]);

  // Give the map a moment to draw before asking anything.
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 4000);
    return () => clearTimeout(timer);
  }, []);

  if (!ready || !user || noteSeen || layout !== 'classic' || tourOpen) return null;
  return createPortal(
    <div className="layout-note" role="dialog" aria-labelledby="layout-note-title">
      <h2 id="layout-note-title" className="tour__title">{t('settingsUi.noteTitle')}</h2>
      <p className="tour__body">{t('settingsUi.noteBody')}</p>
      <div className="tour__actions">
        <span className="tour__spacer" />
        <button type="button" className="btn btn--ghost" onClick={() => setNoteSeen(true)}>{t('settingsUi.noteLater')}</button>
        <button type="button" className="btn btn--primary" onClick={() => { setLayout('new'); setNoteSeen(true); }}>
          {t('settingsUi.noteTry')}
        </button>
      </div>
    </div>,
    document.body,
  );
}
