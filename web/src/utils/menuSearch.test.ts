import { describe, it, expect } from 'vitest';
import { searchMenu, countChoices, type ContextMenuItem } from './menuSearch';

const noop = () => {};
const items: ContextMenuItem[] = [
  { strip: [{ label: 'Set as home', icon: null, action: noop }, { label: 'Remove system', icon: null, action: noop, danger: true }] },
  { label: 'Set destination', action: noop },
  { separator: true },
  { label: 'Route & range', submenu: [
    { label: 'Route from here', action: noop },
    { label: 'Route to here', action: noop },
    { label: 'Jump range from here', action: noop },
  ] },
  { label: 'Save to', submenu: [{ label: 'Add to watchlist', submenu: [{ label: 'No group', action: noop }] }] },
];

describe('searchMenu', () => {
  it('finds rows inside submenus, with where they sit', () => {
    const r = searchMenu(items, 'rou');
    expect(r.map((x) => x.label)).toEqual(['Route & range']);
    const r2 = searchMenu(items, 'here');
    expect(r2.map((x) => `${x.crumb ?? ''}|${x.label}`)).toEqual([
      'Route & range|Route from here', 'Route & range|Route to here', 'Route & range|Jump range from here',
    ]);
  });
  it('a matching submenu comes back whole, a strip button as a row', () => {
    const r = searchMenu(items, 'watch');
    expect(r[0].label).toBe('Add to watchlist');
    expect(r[0].crumb).toBe('Save to');
    expect(r[0].submenu).toHaveLength(1);
    expect(searchMenu(items, 'remove').map((x) => x.label)).toEqual(['Remove system']);
  });
  it('matches at word starts, anywhere in CJK', () => {
    expect(searchMenu(items, 'range').map((x) => x.label)).toEqual(['Route & range']);
    expect(searchMenu([{ label: '路线与范围', action: noop }], '范围')).toHaveLength(1);
  });
  it('nothing for an empty query; counts every choice', () => {
    expect(searchMenu(items, '  ')).toEqual([]);
    expect(countChoices(items)).toBe(7);
  });
});
