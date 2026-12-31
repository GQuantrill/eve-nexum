import { create } from 'zustand';
import { readUserSetting } from '../hooks/useUserSetting';
import { useMapStore } from '../store/mapStore';

// The welcome tour: a few stops that point at the parts of nexum a new pilot
// needs first. It starts on its own once, for an account whose first character
// signed in lately, and any pilot can start it again from Settings.

/** User setting: the tour was finished or skipped. */
export const TOUR_SEEN_KEY = 'nexum.tourSeen';

/** How long after an account's first sign-in the tour still starts by itself. */
export const NEW_PILOT_DAYS = 7;

export type TourStepId =
  | 'welcome' | 'map' | 'pilot' | 'maps' | 'signatures' | 'panes' | 'tools' | 'settings'
  | 'whChart' | 'killLog' | 'jumpPlanner' | 'dscan' | 'heatmap' | 'exits' | 'mapOptions' | 'trackJumps' | 'search' | 'help'
  | 'settingsNew' | 'toolsMenu' | 'mapTools' | 'searchNew' | 'rightClick' | 'contentViews' | 'chainNumbers';

export interface TourStep {
  /** The stop's text: tour.steps.<id>.title / .body */
  id: TourStepId;
  /** data-tour value of the element to point at; none = a card in the middle.
   *  An element that isn't on screen (no system open, say) also gets the middle. */
  target?: string;
  /** Where the help page covers it: /help/#<help> ("Learn more"). */
  help?: string;
  /** Only in this settings layout (settings/layout.ts). */
  layout?: 'classic' | 'new';
  /** Only on a map that numbers its chain (L+1). */
  chainNumbering?: true;
}

export const TOUR_STEPS: TourStep[] = [
  { id: 'welcome', help: 'start' },
  { id: 'map', target: 'map', help: 'mapping' },
  { id: 'rightClick', target: 'map', help: 'rightClick' },
  { id: 'pilot', target: 'pilot', help: 'track' },
  { id: 'maps', target: 'maps', help: 'multiMap' },
  { id: 'signatures', target: 'signatures', help: 'sigPaste' },
  { id: 'panes', target: 'panes', help: 'sidebar' },
  { id: 'tools', target: 'tools', help: 'tools' },
  { id: 'settings', target: 'settings', help: 'settings', layout: 'classic' },
  { id: 'settingsNew', target: 'settings', help: 'uiLayout', layout: 'new' },
];

/** The longer tour, offered at the end of the short one: each tool in turn. */
export const TOUR_MORE_STEPS: TourStep[] = [
  { id: 'whChart', target: 'whchart', help: 'whChart', layout: 'classic' },
  { id: 'killLog', target: 'kills', help: 'killLog', layout: 'classic' },
  { id: 'jumpPlanner', target: 'jumpplanner', help: 'jumpPlan', layout: 'classic' },
  { id: 'dscan', target: 'dscan', help: 'dscan', layout: 'classic' },
  // New layout: those four, fleet transit and replay sit in one Tools menu.
  { id: 'toolsMenu', target: 'toolsmenu', help: 'tools', layout: 'new' },
  { id: 'heatmap', target: 'heatmap', help: 'heatmap' },
  { id: 'exits', target: 'exits', help: 'chainExits' },
  { id: 'contentViews', target: 'mapoptions', help: 'shipReach' },
  { id: 'chainNumbers', target: 'numberall', help: 'chainNum', chainNumbering: true },
  { id: 'mapOptions', target: 'mapoptions', help: 'layout', layout: 'classic' },
  { id: 'mapTools', target: 'mapoptions', help: 'sideLists', layout: 'new' },
  { id: 'trackJumps', target: 'trackjumps', help: 'track' },
  { id: 'search', help: 'palette', layout: 'classic' },
  { id: 'searchNew', help: 'palette', layout: 'new' },
  { id: 'help', target: 'help', help: 'faq' },
];

/** Is this stop for the layout the pilot is using? */
export function forLayout(s: TourStep, layout = readUserSetting<string>('nexum.ui.layout', 'classic')): boolean {
  return !s.layout || s.layout === (layout === 'new' ? 'new' : 'classic');
}

export const tourSteps = (long: boolean): TourStep[] =>
  (long ? [...TOUR_STEPS, ...TOUR_MORE_STEPS] : TOUR_STEPS).filter((s) => forLayout(s));

/** Stops the tour can bring on screen itself even when their part isn't
 *  showing (see WelcomeTour: it opens a system for the signatures panel). */
const SHOWN_BY_TOUR = new Set(['map', 'signatures', 'numberall']);
/** Targets inside the signatures panel: the tour opens a system for them. */
export const IN_SIG_PANEL = new Set(['signatures', 'numberall']);

/**
 * Is this stop worth showing? A stop for a toolbar button the pilot has
 * hidden is left out rather than explained over empty screen. Stops with no
 * target, or ones the tour opens itself, always count.
 */
export function stopPresent(s: TourStep): boolean {
  if (s.chainNumbering && !useMapStore.getState().map?.chainNumbering) return false;
  if (!s.target || SHOWN_BY_TOUR.has(s.target) || typeof document === 'undefined') return true;
  return !!document.querySelector(`[data-tour="${s.target}"]`);
}

/** Should the tour start by itself for this pilot? */
export function shouldAutoStartTour(firstSeenAt: string | null | undefined, seen: boolean, now = Date.now()): boolean {
  if (seen || !firstSeenAt) return false;
  const at = Date.parse(firstSeenAt);
  if (!Number.isFinite(at)) return false;
  return now - at < NEW_PILOT_DAYS * 86_400_000;
}

interface TourState {
  open: boolean;
  /** Carried on past the short tour. */
  long: boolean;
  /** The stops this run shows: decided when it starts and when it carries on. */
  steps: TourStep[];
  step: number;
  start: (present?: (s: TourStep) => boolean) => void;
  go: (step: number) => void;
  /** From the short tour's last stop into the longer one. */
  more: (present?: (s: TourStep) => boolean) => void;
  close: () => void;
}

export const useTour = create<TourState>((set) => ({
  open: false,
  long: false,
  steps: TOUR_STEPS,
  step: 0,
  start: (present = stopPresent) =>
    set({ open: true, long: false, step: 0, steps: TOUR_STEPS.filter((s) => forLayout(s) && present(s)) }),
  go: (step) => set((s) => ({ step: Math.max(0, Math.min(s.steps.length - 1, step)) })),
  more: (present = stopPresent) => set((s) => ({
    long: true, step: s.steps.length, steps: [...s.steps, ...TOUR_MORE_STEPS.filter((x) => forLayout(x) && present(x))],
  })),
  close: () => set({ open: false }),
}));

export const startTour = (): void => useTour.getState().start();

export interface Rect { top: number; left: number; width: number; height: number }

/**
 * Where the card goes beside a highlighted element: below it if it fits, else
 * above, else to whichever side has more room, else over it. Always kept on
 * screen with a margin.
 */
export function placeCard(
  target: Rect | null, card: { width: number; height: number }, view: { width: number; height: number }, gap = 12, margin = 12,
): { top: number; left: number } {
  const clampX = (x: number) => Math.max(margin, Math.min(view.width - card.width - margin, x));
  const clampY = (y: number) => Math.max(margin, Math.min(view.height - card.height - margin, y));
  if (!target) return { top: clampY((view.height - card.height) / 2), left: clampX((view.width - card.width) / 2) };
  const centreX = target.left + target.width / 2 - card.width / 2;
  const centreY = target.top + target.height / 2 - card.height / 2;
  const below = target.top + target.height + gap;
  if (below + card.height + margin <= view.height) return { top: below, left: clampX(centreX) };
  const above = target.top - gap - card.height;
  if (above >= margin) return { top: above, left: clampX(centreX) };
  const right = target.left + target.width + gap;
  const roomRight = view.width - right;
  const roomLeft = target.left - gap;
  if (roomRight >= card.width + margin && roomRight >= roomLeft) return { top: clampY(centreY), left: right };
  if (roomLeft >= card.width + margin) return { top: clampY(centreY), left: target.left - gap - card.width };
  // A target that fills the screen (the map): the card sits over it, centred.
  return { top: clampY(centreY), left: clampX(centreX) };
}
