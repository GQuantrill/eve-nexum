import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { useUserSetting, hasChosenUserSetting, isHydrated } from '../hooks/useUserSetting';
import { TOUR_SEEN_KEY, useTour } from '../utils/tour';
import { UI_LAYOUT_KEY, LAYOUT_NOTE_KEY, isNewPilot, useUiLayout } from './layout';

/**
 * Puts a pilot who has never chosen a layout on the clean one. A pilot who
 * knew the classic layout then gets a one-time note saying what moved and
 * where to switch back (Layout, at the top of Settings), with a button to do
 * it there and then. Either answer closes it for good.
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
      setLayout('new');
      // A new pilot never knew the classic layout: nothing to tell them.
      if (isNewPilot(user.firstSeenAt, tourSeen)) setNoteSeen(true);
    }
  }, [user, tourSeen, setLayout, setNoteSeen]);

  // Give the map a moment to draw before asking anything.
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 4000);
    return () => clearTimeout(timer);
  }, []);

  if (!ready || !user || noteSeen || layout !== 'new' || tourOpen) return null;
  return createPortal(
    <div className="layout-note" role="dialog" aria-labelledby="layout-note-title">
      <h2 id="layout-note-title" className="tour__title">{t('settingsUi.noteTitle')}</h2>
      <p className="tour__body">{t('settingsUi.noteBody')}</p>
      <div className="tour__actions">
        <span className="tour__spacer" />
        <button type="button" className="btn btn--ghost" onClick={() => { setLayout('classic'); setNoteSeen(true); }}>
          {t('settingsUi.noteClassic')}
        </button>
        <button type="button" className="btn btn--primary" onClick={() => setNoteSeen(true)}>{t('settingsUi.noteOk')}</button>
      </div>
    </div>,
    document.body,
  );
}
