import { describe, it, expect } from 'vitest';
import { inSpaceView } from './spaceView';

describe('space view', () => {
  it('shows everything in All', () => {
    for (const c of ['HS', 'C3', 'unknown', 'Drifter']) expect(inSpaceView(c, 'all')).toBe(true);
  });
  it('splits K-space (Pochven included) from everything else', () => {
    for (const c of ['HS', 'LS', 'NS', 'Pochven']) { expect(inSpaceView(c, 'k')).toBe(true); expect(inSpaceView(c, 'j')).toBe(false); }
    for (const c of ['C1', 'C6', 'C13', 'Thera', 'Drifter', 'unknown']) { expect(inSpaceView(c, 'j')).toBe(true); expect(inSpaceView(c, 'k')).toBe(false); }
  });
});
