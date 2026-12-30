// Search for settings, in the Settings window and the map sidebar
// (MapSidebar). While a query is typed, every group (a Settings tab, a
// sidebar section) is shown at once, and each setting that doesn't match is
// hidden. Done on the rendered DOM so every setting, now and later, is
// searchable by the words the pilot actually sees, without a separate index
// to keep up to date.
//
// A group is an element with data-filter-group; its title is the element
// inside with data-filter-title, and its settings are the children of the
// element with data-filter-body (the group itself when it has none). A match
// on the title shows the whole group.
//
// Help text (a hint, a token list) belongs to the setting above it: it shows
// when that setting does, and a match in the help shows the setting too.
// Help at the top, with no setting above it, describes the whole group or
// wrapper, so a match there shows all of it. A
// plain wrapper of several settings is searched inside, unless its first line
// (its heading or label) matches, which shows all of it.
//
// An element with data-filter-keywords (the settings registry's search words)
// shows whole when the query matches those words, as well as by its text.

const HELP = ['map-sidebar__hint', 'map-sidebar__help', 'map-sidebar__tokens', 'map-sidebar__shortcut-note'];
/** Settings themselves, never searched inside: a row, a field, a button. */
const LEAF = /(__row|__field|__shortcut|__action|__toggle)\b/;
/** A wrapper's column headings: kept whenever anything in it shows, so a row
 *  of switches still says what each switch is. */
const HEAD = /(__head|__header|__heading)\b/;
const isHead = (el: Element) =>
  /^H[1-6]$|^THEAD$/.test(el.tagName) || HEAD.test(typeof el.className === 'string' ? el.className : '');
const HIDDEN = 'data-filter-hidden';
const ATTRS = ['placeholder', 'title', 'aria-label', 'data-tooltip', 'data-options'];

/** Lower case, accents off, so "categorie" finds "Catégorie"; hyphens and
 *  runs of spaces become one space, so "star map" finds "star-map". */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[-_/\s]+/g, ' ');
}

/** Every word of the query is somewhere in the text; with `phrase`, the
 *  words together, in order. */
export function matchesQuery(text: string, query: string, phrase = false): boolean {
  const q = foldText(query).trim();
  if (!q) return true;
  const hay = foldText(text);
  if (phrase) return hay.includes(q);
  return q.split(' ').every((w) => hay.includes(w));
}

/** A search of several words that is somewhere as a phrase looks for the
 *  phrase only: "star map" then skips text that says "starts" and "map". */
function phraseMode(root: Element, query: string): boolean {
  const q = foldText(query).trim();
  return q.includes(' ') && foldText(textOf(root)).includes(q);
}

/** What a setting says: its text plus input placeholders, titles, labels, and
 *  the choices of a drop-down list (Select's data-options), which aren't in
 *  the page until the list is opened. */
function textOf(el: Element): string {
  const extra: string[] = [];
  for (const n of [el, ...el.querySelectorAll(ATTRS.map((a) => `[${a}]`).join(', '))]) {
    for (const a of ATTRS) {
      const v = n.getAttribute(a);
      if (v) extra.push(v);
    }
  }
  return `${el.textContent ?? ''} ${extra.join(' ')}`;
}

function setShown(el: Element, show: boolean): void {
  if (show) el.removeAttribute(HIDDEN); else el.setAttribute(HIDDEN, '');
}

/** Clear every mark under `el`. */
function showAll(el: Element): void {
  setShown(el, true);
  for (const n of el.querySelectorAll(`[${HIDDEN}]`)) n.removeAttribute(HIDDEN);
}

const isWrapper = (el: Element) =>
  el.childElementCount >= 2 && !LEAF.test(el.className && typeof el.className === 'string' ? el.className : '')
  && !['LABEL', 'BUTTON', 'SELECT', 'UL', 'OL', 'P', 'TABLE'].includes(el.tagName);

/** Filter the children of `parent`; returns how many settings show. */
function filterChildren(parent: Element, query: string, skip: (el: Element) => boolean, phrase: boolean): number {
  const units: Element[][] = [];
  for (const k of parent.children) {
    if (skip(k)) continue;
    const isHelp = HELP.some((c) => k.classList.contains(c));
    if (isHelp && units.length) units[units.length - 1].push(k);
    else units.push([k]);
  }
  // Help with no setting above it describes everything here: a match on it
  // shows the lot.
  const intro = units[0]?.[0];
  if (intro && HELP.some((c) => intro.classList.contains(c)) && matchesQuery(textOf(intro), query, phrase)) {
    for (const unit of units) for (const el of unit) showAll(el);
    return units.length;
  }
  let shown = 0;
  for (const unit of units) {
    const [head, ...help] = unit;
    const keywords = head.getAttribute('data-filter-keywords');
    if (keywords && matchesQuery(keywords, query)) {
      for (const el of unit) showAll(el);
      shown++;
      continue;
    }
    if (matchesQuery(unit.map(textOf).join(' '), query, phrase) && !(isWrapper(head) && !help.length)) {
      // A setting, or a wrapper with its own help, that matches: all of it.
      for (const el of unit) showAll(el);
      shown++;
      continue;
    }
    if (isWrapper(head) && !help.length) {
      const first = head.firstElementChild;
      if (first && matchesQuery(textOf(first), query, phrase)) { showAll(head); shown++; continue; }
      const inside = filterChildren(head, query, () => false, phrase);
      setShown(head, inside > 0);
      if (inside > 0) for (const c of head.children) if (isHead(c)) showAll(c);
      shown += inside;
      continue;
    }
    for (const el of unit) setShown(el, false);
  }
  return shown;
}

/**
 * Show only what matches `query` under `root`; an empty query shows all.
 * Returns how many settings are showing.
 */
export function applySettingsFilter(root: HTMLElement, query: string): number {
  let shown = 0;
  const phrase = phraseMode(root, query);
  for (const group of root.querySelectorAll<HTMLElement>('[data-filter-group]')) {
    const titleEl = group.querySelector('[data-filter-title]');
    const body = group.querySelector('[data-filter-body]') ?? group;
    if (!query.trim() || matchesQuery(titleEl?.textContent ?? '', query, phrase)) {
      showAll(group);
      shown += Math.max(1, [...body.children].filter((c) => c !== titleEl && !c.contains(titleEl)).length);
      continue;
    }
    const n = filterChildren(body, query, (el) => el === titleEl || el.contains(titleEl), phrase);
    setShown(group, n > 0);
    shown += n;
  }
  return shown;
}
