import { describe, it, expect } from 'vitest';
import { mergeOrder } from './sectionOrder';

describe('mergeOrder', () => {
  const defaults = ['a', 'b', 'c', 'd'] as const;
  it('is the default order with nothing saved', () => {
    expect(mergeOrder(undefined, defaults)).toEqual(['a', 'b', 'c', 'd']);
  });
  it('keeps the saved order', () => {
    expect(mergeOrder(['d', 'c', 'b', 'a'], defaults)).toEqual(['d', 'c', 'b', 'a']);
  });
  it('slots a new section in after the one it follows by default', () => {
    expect(mergeOrder(['c', 'a', 'd'], defaults)).toEqual(['c', 'a', 'b', 'd']);
  });
  it('puts a new first section first, and drops unknown or repeated ids', () => {
    expect(mergeOrder(['x', 'b', 'b', 7, 'c', 'd'], defaults)).toEqual(['a', 'b', 'c', 'd']);
  });
});
