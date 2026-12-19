import { describe, it, expect } from 'vitest';
import { createProximityGate, REALERT_MS } from './proximityGate';

const X = { systemId: 1, jumps: 1 }, far = { systemId: 1, jumps: 30 }, Y = { systemId: 2, jumps: 2 };

describe('proximity alert gate', () => {
  it('alerts once on coming into range', () => {
    const g = createProximityGate();
    expect(g.update(X, 2, true, 0)).toBe(true);
    expect(g.update({ ...X, jumps: 0 }, 2, true, 1)).toBe(false);
  });

  it('stays quiet when the distance flickers as a chain is jumped', () => {
    const g = createProximityGate();
    expect(g.update(X, 2, true, 0)).toBe(true);
    for (let t = 60_000; t < 20 * 60_000; t += 60_000) {
      expect(g.update(far, 2, true, t)).toBe(false);          // new hole, not linked yet
      expect(g.update({ ...X, jumps: 2 }, 2, true, t + 1500)).toBe(false); // linked
    }
  });

  it('alerts again after long enough away, counted from leaving', () => {
    const g = createProximityGate();
    g.update(X, 2, true, 0);
    g.update(far, 2, true, REALERT_MS); // sat in range all that time
    expect(g.update(X, 2, true, REALERT_MS + 1000)).toBe(false);
    g.update(far, 2, true, REALERT_MS + 2000);
    expect(g.update(X, 2, true, 2 * REALERT_MS + 2000)).toBe(true);
  });

  it('alerts for a different threat at once', () => {
    const g = createProximityGate();
    g.update(X, 2, true, 0);
    g.update(far, 2, true, 1000);
    expect(g.update(Y, 2, true, 2000)).toBe(true);
  });

  it('an unknown distance is not leaving', () => {
    const g = createProximityGate();
    g.update(X, 2, true, 0);
    g.update(null, 2, false, 1000);
    expect(g.update(Y, 2, true, 2000)).toBe(false);
  });
});
