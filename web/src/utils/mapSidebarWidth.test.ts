import { describe, it, expect } from 'vitest';
import { clampSidebarWidth, MAP_SIDEBAR_DEFAULT } from './mapSidebarWidth';

describe('clampSidebarWidth', () => {
  it('never goes below the default width', () => {
    expect(clampSidebarWidth(100, 1920)).toBe(MAP_SIDEBAR_DEFAULT);
  });
  it('stops at 480 px on a wide screen', () => {
    expect(clampSidebarWidth(900, 2560)).toBe(480);
  });
  it('stops at 45% of a narrow window', () => {
    expect(clampSidebarWidth(480, 800)).toBe(360);
  });
  it('keeps the default on a window too small for more', () => {
    expect(clampSidebarWidth(400, 400)).toBe(MAP_SIDEBAR_DEFAULT);
  });
});
