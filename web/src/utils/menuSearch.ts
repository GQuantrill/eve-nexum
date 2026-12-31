// Context menu model and its type-to-search (components/ui/ContextMenu.tsx).
import type { ReactNode } from 'react';

/** One icon button in a strip: the quick one-click actions at the top. */
export interface ContextMenuStripButton {
  label: string;
  icon: ReactNode;
  action: () => void;
  /** Lit: the thing it toggles is on (home set, locked, kept). */
  active?: boolean;
  /** Set apart at the right end, in red (remove). */
  danger?: boolean;
  /** Longer hover text than the label, when it needs explaining. */
  tooltip?: string;
}

export type ContextMenuItem =
  | { separator: true }
  | { separator?: false; strip: ContextMenuStripButton[] }
  | {
      separator?: false;
      strip?: undefined;
      label: string;
      icon?: ReactNode;
      action?: () => void;
      disabled?: boolean;
      /** Hover text, e.g. why an item is disabled. Set on the row rather than
       *  the button: browsers still send mouseover through a disabled button,
       *  and TooltipLayer finds the nearest [data-tooltip] from there. */
      tooltip?: string;
      checked?: boolean;
      submenu?: ContextMenuItem[];
      /** Custom flyout content shown in place of a list submenu (e.g. a grid
       *  picker). Receives the menu's close handler so its own controls can
       *  dismiss the menu after acting. Ignored when `submenu` is set. */
      flyout?: (close: () => void) => ReactNode;
      /** Search results only: the submenus it sits in, shown before it. */
      crumb?: string;
    };

export type RowItem = Extract<ContextMenuItem, { label: string }>;

/** Menus showing more than this many rows get the search box. */
export const SEARCH_FROM = 8;

export const isSep = (i: ContextMenuItem): i is { separator: true } => 'separator' in i && !!i.separator;
export const isStrip = (i: ContextMenuItem): i is { strip: ContextMenuStripButton[] } => 'strip' in i && !!i.strip;

/** Rows the menu shows (a strip is one), not what its submenus hold. */
export function countRows(items: ContextMenuItem[]): number {
  return items.filter((i) => !isSep(i)).length;
}

export function countChoices(items: ContextMenuItem[]): number {
  let n = 0;
  for (const i of items) {
    if (isSep(i)) continue;
    if (isStrip(i)) n += i.strip.length;
    else n += i.submenu ? countChoices(i.submenu) : 1;
  }
  return n;
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const WORD = /[\p{L}\p{N}]/u;

/** Does the label have the query at the start of a word? "rou" finds Route,
 *  not the middle of "group". Chinese, Japanese and Korean have no spaces
 *  between words, so there anywhere counts. */
export function labelMatches(label: string, q: string): boolean {
  const l = label.toLowerCase();
  for (let i = l.indexOf(q); i !== -1; i = l.indexOf(q, i + 1)) {
    if (i === 0 || !WORD.test(l[i - 1]) || CJK.test(q[0])) return true;
  }
  return false;
}

/** Everything the query matches, from every level, flat. A submenu whose own
 *  name matches comes back whole; a strip button becomes an ordinary row. */
export function searchMenu(items: ContextMenuItem[], query: string, path: string[] = []): RowItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const crumb = path.length ? path.join(' › ') : undefined;
  const out: RowItem[] = [];
  for (const i of items) {
    if (isSep(i)) continue;
    if (isStrip(i)) {
      for (const b of i.strip) if (labelMatches(b.label, q)) out.push({ label: b.label, icon: b.icon, action: b.action, crumb });
      continue;
    }
    if (labelMatches(i.label, q)) out.push({ ...i, crumb });
    else if (i.submenu) out.push(...searchMenu(i.submenu, q, [...path, i.label]));
  }
  return out;
}

