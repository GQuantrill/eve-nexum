import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../context/AuthContext';
import { useUserSetting } from '../../hooks/useUserSetting';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import { useMapStore } from '../../store/mapStore';
import { TOUR_MORE_STEPS, stopPresent, forLayout, TOUR_SEEN_KEY, shouldAutoStartTour, placeCard, useTour, IN_SIG_PANEL, type Rect } from '../../utils/tour';

// The welcome tour (utils/tour.ts): the page dimmed but for the part being
// explained, with a card beside it. Clicks outside the card do nothing, so a
// pilot can't wander off half-way and lose it; Skip or Esc ends it.

/** A dialog of the app's own is up (first-login opt-ins, the scope picker):
 *  the tour waits until the pilot has dealt with it. */
const dialogOpen = () => !!document.querySelector('.modal-overlay, .settings-modal__overlay');

function targetRect(target: string | undefined): Rect | null {
  if (!target) return null;
  const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return null; // collapsed or hidden
  const pad = 6;
  const top = Math.max(0, r.top - pad);
  const left = Math.max(0, r.left - pad);
  return {
    top, left,
    width: Math.min(window.innerWidth, r.right + pad) - left,
    height: Math.min(window.innerHeight, r.bottom + pad) - top,
  };
}

const sameRect = (a: Rect | null, b: Rect | null) =>
  a === b || (!!a && !!b && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height);

export function WelcomeTour() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [seen, setSeen] = useUserSetting<boolean>(TOUR_SEEN_KEY, false);
  const { open, long, steps, step, start, go, more, close } = useTour();

  // Start by itself once, for a new pilot, when nothing else is on screen.
  const autoTried = useRef(false);
  useEffect(() => {
    if (autoTried.current || !user || !shouldAutoStartTour(user.firstSeenAt, seen)) return;
    let timer: ReturnType<typeof setTimeout>;
    const tryStart = () => {
      if (dialogOpen()) { timer = setTimeout(tryStart, 1500); return; }
      // Marked only once it runs: a re-run of this effect (the user object
      // refreshing) cancels the pending timer and must be able to set another.
      autoTried.current = true;
      start();
    };
    timer = setTimeout(tryStart, 1500); // let the map draw first
    return () => clearTimeout(timer);
  }, [user, seen, start]);

  const finish = () => { close(); if (!seen) setSeen(true); };
  useEscapeClose(finish, open);

  // Started from Settings: get the settings window out of the way.
  const setSettingsOpen = useMapStore((s) => s.setMapSettingsOpen);
  useEffect(() => { if (open) setSettingsOpen(false); }, [open, setSettingsOpen]);

  const current = steps[step];

  // The signatures stop points at the signature list, which only shows with a
  // system open. With none open, the tour opens one -- where the pilot is,
  // else home, else the first on the map -- and closes it again after.
  const selectSystem = useMapStore((s) => s.selectSystem);
  const openedForTour = useRef<string | null>(null);
  useEffect(() => {
    if (!open || !current?.target || !IN_SIG_PANEL.has(current.target)) return;
    const st = useMapStore.getState();
    if (st.selectedSystemId || document.querySelector('[data-tour="signatures"]')) return;
    const systems = st.map?.systems ?? [];
    const pick = systems.find((x) => x.id === st.currentSystemId) ?? systems.find((x) => x.isHome) ?? systems[0];
    if (!pick) return;
    openedForTour.current = pick.id;
    selectSystem(pick.id);
    return () => {
      // Put it back only if the pilot didn't pick something else meanwhile.
      if (useMapStore.getState().selectedSystemId === openedForTour.current) selectSystem(null);
      openedForTour.current = null;
    };
  }, [open, current, selectSystem]);
  const [rect, setRect] = useState<Rect | null>(null);
  // Follows the element while it's shown: panels open, the window resizes.
  useEffect(() => {
    if (!open) return;
    const update = () => setRect((prev) => { const next = targetRect(current.target); return sameRect(prev, next) ? prev : next; });
    update();
    const id = setInterval(update, 250);
    window.addEventListener('resize', update);
    return () => { clearInterval(id); window.removeEventListener('resize', update); };
  }, [open, current]);

  const cardRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    if (!open || !cardRef.current) return;
    const c = cardRef.current.getBoundingClientRect();
    setPos(placeCard(rect, { width: c.width, height: c.height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [open, rect, step]);

  // Arrow keys step through it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); if (step < steps.length - 1) go(step + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(step - 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, step, steps.length, go]);

  if (!open) return null;
  const last = step === steps.length - 1;
  const moreCount = TOUR_MORE_STEPS.filter((s) => forLayout(s) && stopPresent(s)).length;
  // The short tour's end offers the longer one.
  const offerMore = last && !long && moreCount > 0;
  // A stop whose part isn't on screen says where to find it instead.
  const missing = !!current.target && !rect;

  return createPortal(
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      {rect
        ? <div className="tour__spot" style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }} />
        : <div className="tour__dim" />}
      <div
        ref={cardRef}
        className="tour__card"
        style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden' }}
      >
        <div className="tour__step">{t('tour.stepOf', { n: step + 1, total: steps.length })}</div>
        <h2 id="tour-title" className="tour__title">{t(`tour.steps.${current.id}.title`)}</h2>
        <p className="tour__body">{t(`tour.steps.${current.id}.body`)}</p>
        {offerMore && <p className="tour__body tour__body--hint">{t('tour.moreHint')}</p>}
        {current.help && (
          <a className="tour__more" href={`/help/#${current.help}`} target="_blank" rel="noopener noreferrer">{t('tour.learnMore')}</a>
        )}
        {missing && <p className="tour__body tour__body--hint">{t(`tour.steps.${current.id}.missing`, { defaultValue: '' })}</p>}
        <div className="tour__dots" aria-hidden="true">
          {steps.map((s, i) => <span key={s.id} className={`tour__dot${i === step ? ' tour__dot--on' : ''}`} />)}
        </div>
        <div className="tour__actions">
          {!last && <button type="button" className="btn btn--ghost" onClick={finish}>{t('tour.skip')}</button>}
          <span className="tour__spacer" />
          {step > 0 && <button type="button" className="btn btn--ghost" onClick={() => go(step - 1)}>{t('tour.back')}</button>}
          {offerMore && <button type="button" className="btn btn--ghost" onClick={finish}>{t('tour.done')}</button>}
          {offerMore
            ? <button type="button" className="btn btn--primary" onClick={() => more()} autoFocus>{t('tour.more', { count: moreCount })}</button>
            : last
            ? <button type="button" className="btn btn--primary" onClick={finish} autoFocus>{t('tour.done')}</button>
            : <button type="button" className="btn btn--primary" onClick={() => go(step + 1)} autoFocus>{t('tour.next')}</button>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
