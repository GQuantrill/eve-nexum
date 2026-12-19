import { create } from 'zustand';

// The welcome tour: a few stops that point at the parts of nexum a new pilot
// needs first. It starts on its own once, for an account whose first character
// signed in lately, and any pilot can start it again from Settings.

/** User setting: the tour was finished or skipped. */
export const TOUR_SEEN_KEY = 'nexum.tourSeen';

/** How long after an account's first sign-in the tour still starts by itself. */
export const NEW_PILOT_DAYS = 7;

export type TourStepId =
  | 'welcome' | 'map' | 'pilot' | 'maps' | 'signatures' | 'panes' | 'tools' | 'settings'
  | 'whChart' | 'killLog' | 'jumpPlanner' | 'dscan' | 'heatmap' | 'exits' | 'mapOptions' | 'trackJumps' | 'search' | 'help';

export interface TourStep {
  /** The stop's text: tour.steps.<id>.title / .body */
  id: TourStepId;
  /** data-tour value of the element to point at; none = a card in the middle.
   *  An element that isn't on screen (no system open, say) also gets the middle. */
  target?: string;
}

export const TOUR_STEPS: TourStep[] = [
  { id: 'welcome' },
  { id: 'map', target: 'map' },
  { id: 'pilot', target: 'pilot' },
  { id: 'maps', target: 'maps' },
  { id: 'signatures', target: 'signatures' },
  { id: 'panes', target: 'panes' },
  { id: 'tools', target: 'tools' },
  { id: 'settings', target: 'settings' },
];

/** The longer tour, offered at the end of the short one: each tool in turn. */
export const TOUR_MORE_STEPS: TourStep[] = [
  { id: 'whChart', target: 'whchart' },
  { id: 'killLog', target: 'kills' },
  { id: 'jumpPlanner', target: 'jumpplanner' },
  { id: 'dscan', target: 'dscan' },
  { id: 'heatmap', target: 'heatmap' },
  { id: 'exits', target: 'exits' },
  { id: 'mapOptions', target: 'mapoptions' },
  { id: 'trackJumps', target: 'trackjumps' },
  { id: 'search' },
  { id: 'help', target: 'help' },
];

export const tourSteps = (long: boolean): TourStep[] => (long ? [...TOUR_STEPS, ...TOUR_MORE_STEPS] : TOUR_STEPS);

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
  step: number;
  start: () => void;
  go: (step: number) => void;
  /** From the short tour's last stop into the longer one. */
  more: () => void;
  close: () => void;
}

export const useTour = create<TourState>((set) => ({
  open: false,
  long: false,
  step: 0,
  start: () => set({ open: true, long: false, step: 0 }),
  go: (step) => set((s) => ({ step: Math.max(0, Math.min(tourSteps(s.long).length - 1, step)) })),
  more: () => set({ long: true, step: TOUR_STEPS.length }),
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
