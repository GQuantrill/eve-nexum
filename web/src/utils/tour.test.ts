import { describe, it, expect, beforeEach } from 'vitest';
import { shouldAutoStartTour, placeCard, useTour, tourSteps, TOUR_STEPS, TOUR_MORE_STEPS } from './tour';

const DAY = 86_400_000;
const now = Date.parse('2026-12-19T12:00:00Z');

describe('who the welcome tour starts for by itself', () => {
  it('a pilot whose account is new and who has not seen it', () => {
    expect(shouldAutoStartTour(new Date(now - DAY).toISOString(), false, now)).toBe(true);
  });
  it('not a pilot who finished or skipped it', () => {
    expect(shouldAutoStartTour(new Date(now - DAY).toISOString(), true, now)).toBe(false);
  });
  it('not a long-standing pilot, nor one the server says nothing about', () => {
    expect(shouldAutoStartTour(new Date(now - 30 * DAY).toISOString(), false, now)).toBe(false);
    expect(shouldAutoStartTour(null, false, now)).toBe(false);
    expect(shouldAutoStartTour('nonsense', false, now)).toBe(false);
  });
});

describe('carrying on into the longer tour', () => {
  beforeEach(() => useTour.getState().start());

  it('the short tour stops at its own last stop', () => {
    useTour.getState().go(99);
    expect(useTour.getState().step).toBe(TOUR_STEPS.length - 1);
  });

  it('"show me more" goes on to the first extra stop, and can go back', () => {
    useTour.getState().go(TOUR_STEPS.length - 1);
    useTour.getState().more();
    const s = useTour.getState();
    expect(s.long).toBe(true);
    expect(tourSteps(s.long)[s.step]).toBe(TOUR_MORE_STEPS[0]);
    s.go(s.step - 1);
    expect(useTour.getState().step).toBe(TOUR_STEPS.length - 1);
  });

  it('starting again is the short tour from the top', () => {
    useTour.getState().more();
    useTour.getState().start();
    expect(useTour.getState()).toMatchObject({ open: true, long: false, step: 0 });
  });
});

describe('where the card goes', () => {
  const view = { width: 1200, height: 800 };
  const card = { width: 300, height: 200 };

  it('in the middle when there is nothing to point at', () => {
    expect(placeCard(null, card, view)).toEqual({ top: 300, left: 450 });
  });
  it('below a toolbar button, kept on screen at the right edge', () => {
    const p = placeCard({ top: 10, left: 1170, width: 24, height: 24 }, card, view);
    expect(p.top).toBe(46);
    expect(p.left).toBe(1200 - 300 - 12);
  });
  it('beside a tall pane down the left', () => {
    expect(placeCard({ top: 50, left: 0, width: 240, height: 750 }, card, view)).toEqual({ top: 325, left: 252 });
  });
  it('over the map when it fills the screen', () => {
    expect(placeCard({ top: 0, left: 0, width: 1200, height: 800 }, card, view)).toEqual({ top: 300, left: 450 });
  });
});
