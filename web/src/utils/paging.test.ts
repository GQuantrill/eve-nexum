import { describe, it, expect } from 'vitest';
import { clampPage, pageCount, pageSizeOf, pageSlice } from './paging';

describe('paging', () => {
  const rows = Array.from({ length: 120 }, (_, i) => i);

  it('slices the page asked for', () => {
    expect(pageSlice(rows, 0, 50)).toEqual(rows.slice(0, 50));
    expect(pageSlice(rows, 2, 50)).toEqual(rows.slice(100, 120));
  });

  it('keeps the page inside the list when it shrinks', () => {
    expect(clampPage(5, 120, 50)).toBe(2);
    expect(clampPage(-1, 120, 50)).toBe(0);
    expect(pageSlice(rows.slice(0, 10), 3, 50)).toEqual(rows.slice(0, 10));
    expect(clampPage(0, 0, 50)).toBe(0);
  });

  it('counts at least one page', () => {
    expect(pageCount(0, 50)).toBe(1);
    expect(pageCount(101, 50)).toBe(3);
  });

  it('falls back to the default size for a size it does not offer', () => {
    expect(pageSizeOf(100)).toBe(100);
    expect(pageSizeOf(7)).toBe(50);
    expect(pageSizeOf('x')).toBe(50);
  });
});
