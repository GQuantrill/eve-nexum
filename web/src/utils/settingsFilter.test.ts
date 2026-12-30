import { describe, it, expect } from 'vitest';
import { applySettingsFilter, matchesQuery } from './settingsFilter';

function build(): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = `
    <div data-filter-group>
      <h3 data-filter-title>Map options</h3>
      <div class="map-sidebar__row" id="grid"><label>Show grid</label></div>
      <div class="map-sidebar__row" id="pattern"><label>Placement pattern</label><div data-options="Clockwise | Flower"><button>Clockwise</button></div></div>
      <div class="map-sidebar__row" id="stars"><label>Place by star-map position</label></div>
      <div class="map-sidebar__hint" id="starsHint">Out of a wormhole into K-space</div>
    </div>
    <div data-filter-group id="g2">
      <h3 data-filter-title>Shortcuts</h3>
      <div class="map-sidebar__shortcut" id="undo"><kbd>Ctrl + Z</kbd><span>Undo</span></div>
    </div>
    <div data-filter-group id="g4">
      <button><span data-filter-title>Stale System Fade</span></button>
      <div data-filter-body>
        <div class="map-sidebar__hint">Dim old chain residue</div>
        <div class="map-sidebar__row" id="fade"><label>Fade after</label></div>
      </div>
    </div>
    <div data-filter-group id="g3">
      <button><span data-filter-title>Tracking</span></button>
      <div data-filter-body>
        <div class="notif-grid" id="grid2"><div class="notif-grid__head" id="cols"><span>Desktop</span><span>Sound</span></div><div class="notif-grid__row"><span>Inbound K162</span></div><div class="notif-grid__row" id="wl"><span>Watchlist match</span></div></div>
        <div id="wrap"><span>Alerts</span><div class="map-sidebar__row" id="sound"><label>Sound</label></div><div class="map-sidebar__row" id="volume"><label>Volume</label></div></div>
      </div>
    </div>`;
  return root;
}
const hidden = (root: HTMLElement, id: string) => root.querySelector(`#${id}`)!.hasAttribute('data-filter-hidden');

describe('settings search', () => {
  it('matches every word, ignoring case and accents', () => {
    expect(matchesQuery('Catégorie de carte', 'categorie CARTE')).toBe(true);
    expect(matchesQuery('Show grid', 'grid lines')).toBe(false);
  });

  it('shows a setting with its help, and hides groups with nothing left', () => {
    const root = build();
    expect(applySettingsFilter(root, 'star')).toBe(1);
    expect(hidden(root, 'stars')).toBe(false);
    expect(hidden(root, 'starsHint')).toBe(false);
    expect(hidden(root, 'grid')).toBe(true);
    expect(hidden(root, 'g2')).toBe(true);
  });

  it('searches inside a wrapper, or shows all of it when its heading matches', () => {
    const root = build();
    expect(applySettingsFilter(root, 'volume')).toBe(1);
    expect(hidden(root, 'volume')).toBe(false);
    expect(hidden(root, 'sound')).toBe(true);
    expect(hidden(root, 'wrap')).toBe(false);
    applySettingsFilter(root, 'alerts');
    expect(hidden(root, 'sound')).toBe(false);
    expect(hidden(root, 'volume')).toBe(false);
    applySettingsFilter(root, 'tracking');
    expect(hidden(root, 'sound')).toBe(false);
  });

  it('shows a whole section when its opening description matches', () => {
    const root = build();
    applySettingsFilter(root, 'residue');
    expect(hidden(root, 'fade')).toBe(false);
  });

  it('keeps a grid\'s column headings with a matching row', () => {
    const root = build();
    applySettingsFilter(root, 'watchlist');
    expect(hidden(root, 'wl')).toBe(false);
    expect(hidden(root, 'cols')).toBe(false);
  });

  it('looks for a phrase when it is there, else for each word', () => {
    const root = build();
    const extra = document.createElement('div');
    extra.innerHTML = '<div data-filter-group><h3 data-filter-title>Appearance</h3><div class="map-sidebar__row" id="season"><label>Seasonal theme</label></div><div class="map-sidebar__hint">Snow on the map. Starts off for some.</div></div>';
    root.append(extra.firstElementChild!);
    applySettingsFilter(root, 'star map');
    expect(hidden(root, 'stars')).toBe(false);
    expect(hidden(root, 'season')).toBe(true);
    applySettingsFilter(root, 'snow starts');
    expect(hidden(root, 'season')).toBe(false);
    applySettingsFilter(root, 'grid show');
    expect(hidden(root, 'grid')).toBe(false);
  });

  it('finds a drop-down by a choice that is not showing', () => {
    const root = build();
    expect(applySettingsFilter(root, 'flower')).toBe(1);
    expect(hidden(root, 'pattern')).toBe(false);
    expect(hidden(root, 'grid')).toBe(true);
  });

  it('finds a setting by its help text, a whole tab by its name, and clears', () => {
    const root = build();
    expect(applySettingsFilter(root, 'wormhole')).toBe(1);
    expect(hidden(root, 'stars')).toBe(false);
    expect(applySettingsFilter(root, 'shortcuts')).toBe(1);
    expect(hidden(root, 'undo')).toBe(false);
    expect(applySettingsFilter(root, '')).toBeGreaterThan(0);
    expect(hidden(root, 'grid')).toBe(false);
  });
  it('finds a setting by its registry search words', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div data-filter-group>
        <h3 data-filter-title>Map view</h3>
        <div class="settings-entry" data-filter-keywords="overlap cross" id="routes"><div class="map-sidebar__row"><label>Route links around systems</label></div><div class="map-sidebar__hint">Bends links</div></div>
        <div class="settings-entry" id="grid"><div class="map-sidebar__row"><label>Show grid</label></div></div>
      </div>`;
    expect(applySettingsFilter(root, 'overlap')).toBe(1);
    expect(root.querySelector('#routes')!.hasAttribute('data-filter-hidden')).toBe(false);
    expect(root.querySelector('#routes .map-sidebar__hint')!.hasAttribute('data-filter-hidden')).toBe(false);
    expect(root.querySelector('#grid')!.hasAttribute('data-filter-hidden')).toBe(true);
  });
});
