import { describe, it, expect } from 'vitest';
import { watchSystems, unwatchSystems, watchEntryFor, watchGroups } from './watchSystems';
import type { WatchEntry } from '../types';

let n = 0;
const id = () => `n${++n}`;
const entry = (query: string, over: Partial<WatchEntry> = {}): WatchEntry =>
  ({ id: query, match: { by: 'system', query }, note: 'mine', marker: 'avoid', ...over });

describe('watching systems from the map', () => {
  it('adds to a group, or to none', () => {
    const a = watchSystems([], ['J100001'], undefined, 75, id).items;
    const b = watchSystems(a, ['J100002'], 'Farm', 75, id).items;
    expect(b.map((e) => e.group)).toEqual([undefined, 'Farm']);
    expect(watchGroups(b)).toEqual(['Farm']);
  });

  it('moves a watched system, keeping its marker and note', () => {
    const { items } = watchSystems([entry('j100001')], ['J100001'], 'Farm', 75, id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ group: 'Farm', marker: 'avoid', note: 'mine' });
  });

  it('stops at the cap and says so', () => {
    const r = watchSystems([entry('A')], ['B', 'C'], undefined, 2, id);
    expect(r.full).toBe(true);
    expect(r.items).toHaveLength(2);
  });

  it('leaves entries with extra criteria alone', () => {
    const odd = entry('A', { criteria: [{ by: 'frigHole' }] });
    expect(watchEntryFor([odd], 'A')).toBeUndefined();
    expect(unwatchSystems([odd, entry('A')], ['a'])).toEqual([odd]);
  });
});
