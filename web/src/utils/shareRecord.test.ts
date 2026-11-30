import { describe, it, expect } from 'vitest';
import { shareRecord } from './shareRecord';

describe('shareRecord', () => {
  it('returns prev itself when nothing changed', () => {
    const prev = { a: ['C5'], b: ['HS', 'C2'] };
    expect(shareRecord(prev, { a: ['C5'], b: ['HS', 'C2'] })).toBe(prev);
  });

  it('keeps unchanged entries and takes changed ones', () => {
    const prev = { a: ['C5'], b: ['HS'] };
    const next = { a: ['C5'], b: ['NS'] };
    const out = shareRecord(prev, next);
    expect(out).not.toBe(prev);
    expect(out.a).toBe(prev.a);
    expect(out.b).toBe(next.b);
  });

  it('notices added and removed systems', () => {
    const prev = { a: [1] };
    expect(shareRecord(prev, { a: [1], b: [2] })).not.toBe(prev);
    expect(shareRecord({ a: [1], b: [2] }, { a: [1] })).toEqual({ a: [1] });
  });
});
