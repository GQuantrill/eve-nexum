import { describe, it, expect } from 'vitest';
import { applySettingsFilter, matchesQuery } from './settingsFilter';

function build(): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = `
    <div class="settings-modal__group">
      <h3 class="settings-modal__group-title">Map options</h3>
      <div class="map-sidebar__row" id="grid"><label>Show grid</label></div>
      <div class="map-sidebar__row" id="pattern"><label>Placement pattern</label><div data-options="Clockwise | Flower"><button>Clockwise</button></div></div>
      <div class="map-sidebar__row" id="stars"><label>Place by star-map position</label></div>
      <div class="map-sidebar__hint" id="starsHint">Out of a wormhole into K-space</div>
    </div>
    <div class="settings-modal__group" id="g2">
      <h3 class="settings-modal__group-title">Shortcuts</h3>
      <div class="map-sidebar__shortcut" id="undo"><kbd>Ctrl + Z</kbd><span>Undo</span></div>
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
    expect(applySettingsFilter(root, '')).toBe(4);
    expect(hidden(root, 'grid')).toBe(false);
  });
});
