import { describe, it, expect, beforeEach } from 'vitest';
import { shouldAutoStartTour, placeCard, useTour, TOUR_STEPS as ALL_STEPS, TOUR_MORE_STEPS as ALL_MORE, forLayout, stopPresent } from './tour';
import { useMapStore } from '../store/mapStore';

// The stops a classic-layout pilot gets (no layout chosen = classic).
const TOUR_STEPS = ALL_STEPS.filter((s) => forLayout(s, 'classic'));
const TOUR_MORE_STEPS = ALL_MORE.filter((s) => forLayout(s, 'classic'));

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
  const all = () => true;
  beforeEach(() => useTour.getState().start(all));

  it('the short tour stops at its own last stop', () => {
    useTour.getState().go(99);
    expect(useTour.getState().step).toBe(TOUR_STEPS.length - 1);
  });

  it('"show me more" goes on to the first extra stop, and can go back', () => {
    useTour.getState().go(TOUR_STEPS.length - 1);
    useTour.getState().more(all);
    const s = useTour.getState();
    expect(s.long).toBe(true);
    expect(s.steps[s.step]).toBe(TOUR_MORE_STEPS[0]);
    s.go(s.step - 1);
    expect(useTour.getState().step).toBe(TOUR_STEPS.length - 1);
  });

  it('starting again is the short tour from the top', () => {
    useTour.getState().more(all);
    useTour.getState().start(all);
    expect(useTour.getState()).toMatchObject({ open: true, long: false, step: 0 });
  });
});

describe('stops for hidden toolbar buttons', () => {
  it('are left out, and the count follows', () => {
    const hidden = new Set(['kills', 'dscan']);
    useTour.getState().start((s) => !s.target || !hidden.has(s.target));
    useTour.getState().more((s) => !s.target || !hidden.has(s.target));
    const ids = useTour.getState().steps.map((s) => s.id);
    expect(ids).not.toContain('killLog');
    expect(ids).not.toContain('dscan');
    expect(ids).toHaveLength(TOUR_STEPS.length + TOUR_MORE_STEPS.length - 2);
  });
});

describe('the layouts', () => {
  it('each gets its own stops', () => {
    const classic = [...ALL_STEPS, ...ALL_MORE].filter((s) => forLayout(s, 'classic')).map((s) => s.id);
    const neu = [...ALL_STEPS, ...ALL_MORE].filter((s) => forLayout(s, 'new')).map((s) => s.id);
    expect(classic).toContain('killLog');
    expect(classic).not.toContain('toolsMenu');
    expect(neu).toContain('toolsMenu');
    expect(neu).toContain('settingsNew');
    expect(neu).not.toContain('killLog');
    expect(neu).not.toContain('settings');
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

describe('"Learn more" links', () => {
  it('each lands on a section of the help page', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const page = readFileSync(join(__dirname, '../../public/help/index.html'), 'utf8');
    for (const s of [...TOUR_STEPS, ...TOUR_MORE_STEPS]) {
      if (s.help) expect(page, `#${s.help}`).toContain(`id="${s.help}"`);
    }
  });
});

describe('the chain numbers stop', () => {
  const stop = ALL_MORE.find((s) => s.id === 'chainNumbers')!;
  it('shows only on a map that numbers its chain', () => {
    const map = useMapStore.getState().map;
    useMapStore.setState({ map: { ...map, chainNumbering: false } });
    expect(stopPresent(stop)).toBe(false);
    // On: the tour opens a system for it, so its button needn't be on screen yet.
    useMapStore.setState({ map: { ...map, chainNumbering: true } });
    expect(stopPresent(stop)).toBe(true);
    useMapStore.setState({ map });
  });
});
