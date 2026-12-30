// The Settings window's search (MapSidebar): while a query is typed, every tab
// is shown at once, one group per tab, and each setting that doesn't match is
// hidden. Done on the rendered DOM so every setting, now and later, is
// searchable by the words the pilot actually sees, without a separate index
// to keep up to date.
//
// A group's direct children are the settings. Help text (a hint, a token list)
// belongs to the setting above it: it shows when that setting does, and a
// match in the help shows the setting too. A match on a tab's own name shows
// the whole tab.

const HELP = ['map-sidebar__hint', 'map-sidebar__help', 'map-sidebar__tokens', 'map-sidebar__shortcut-note'];
export const GROUP_CLASS = 'settings-modal__group';
export const GROUP_TITLE_CLASS = 'settings-modal__group-title';
const HIDDEN = 'data-filter-hidden';

/** Lower case, accents off, so "categorie" finds "Catégorie". */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Every word of the query is somewhere in the text. */
export function matchesQuery(text: string, query: string): boolean {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = foldText(text);
  return words.every((w) => hay.includes(w));
}

/** What a setting says: its text plus input placeholders, titles, labels, and
 *  the choices of a drop-down list (Select's data-options), which aren't in
 *  the page until the list is opened. */
function textOf(el: Element): string {
  const extra: string[] = [];
  for (const n of [el, ...el.querySelectorAll('[placeholder], [title], [aria-label], [data-tooltip], [data-options]')]) {
    for (const a of ['placeholder', 'title', 'aria-label', 'data-tooltip', 'data-options']) {
      const v = n.getAttribute(a);
      if (v) extra.push(v);
    }
  }
  return `${el.textContent ?? ''} ${extra.join(' ')}`;
}

/**
 * Show only what matches `query` under `root`; an empty query shows all.
 * Returns how many settings are showing.
 */
export function applySettingsFilter(root: HTMLElement, query: string): number {
  let shown = 0;
  for (const group of root.querySelectorAll<HTMLElement>(`.${GROUP_CLASS}`)) {
    const kids = [...group.children].filter((c) => !c.classList.contains(GROUP_TITLE_CLASS));
    const title = group.querySelector(`.${GROUP_TITLE_CLASS}`)?.textContent ?? '';
    const all = !query.trim() || matchesQuery(title, query);
    // Settings with their help text after them.
    const units: Element[][] = [];
    for (const k of kids) {
      const isHelp = HELP.some((c) => k.classList.contains(c));
      if (isHelp && units.length) units[units.length - 1].push(k);
      else units.push([k]);
    }
    let groupShown = 0;
    for (const unit of units) {
      const show = all || matchesQuery(unit.map(textOf).join(' '), query);
      for (const el of unit) {
        if (show) el.removeAttribute(HIDDEN); else el.setAttribute(HIDDEN, '');
      }
      if (show) groupShown++;
    }
    if (groupShown) group.removeAttribute(HIDDEN); else group.setAttribute(HIDDEN, '');
    shown += groupShown;
  }
  return shown;
}
