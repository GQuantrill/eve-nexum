import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CaretRightIcon, CheckIcon, MagnifyingGlassIcon } from '../../icons';
import { SEARCH_FROM, countRows, isSep, isStrip, searchMenu } from '../../utils/menuSearch';

export type { ContextMenuItem, ContextMenuStripButton } from '../../utils/menuSearch';
import type { ContextMenuItem, ContextMenuStripButton, RowItem } from '../../utils/menuSearch';

interface Props {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

function Strip({ buttons, onClose }: { buttons: ContextMenuStripButton[]; onClose: () => void }) {
  const btn = (b: ContextMenuStripButton) => (
    <button
      key={b.label}
      type="button"
      className={`context-menu__strip-btn${b.active ? ' context-menu__strip-btn--active' : ''}${b.danger ? ' context-menu__strip-btn--danger' : ''}`}
      data-tooltip={b.tooltip ? `${b.label}: ${b.tooltip}` : b.label}
      aria-label={b.label}
      aria-pressed={b.active === undefined ? undefined : b.active}
      onMouseDown={(e) => { e.stopPropagation(); b.action(); onClose(); }}
    >
      {b.icon}
    </button>
  );
  const main = buttons.filter((b) => !b.danger);
  const danger = buttons.filter((b) => b.danger);
  return (
    <li className="context-menu__strip" role="group">
      {main.map(btn)}
      {danger.length > 0 && <span className="context-menu__strip-gap" />}
      {danger.map(btn)}
    </li>
  );
}

/** A submenu or flyout beside its row. Measured as it opens: it moves up as
 *  far as it must to stay on screen, opens to the left when there's no room
 *  on the right, and scrolls only if it's taller than the whole window. */
function SubBox({ as, flyout, children }: { as: 'ul' | 'div'; flyout?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLElement | null>(null);
  const [fit, setFit] = useState<{ dy: number; left: boolean; maxH?: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || fit) return;
    const r = el.getBoundingClientRect();
    const room = window.innerHeight - 8;
    const tall = r.height > room;
    let dy = 0;
    if (tall) dy = 4 - r.top;
    else if (r.bottom > window.innerHeight - 4) dy = window.innerHeight - 4 - r.bottom;
    const parent = el.parentElement?.getBoundingClientRect();
    const left = r.right > window.innerWidth - 4 && !!parent && parent.left - r.width >= 4;
    setFit({ dy, left, maxH: tall ? room : undefined });
  }, [fit]);
  const cls = `context-menu context-menu--sub${flyout ? ' context-menu--flyout' : ''}${fit?.left ? ' context-menu--sub-left' : ''}${fit?.maxH ? ' context-menu--sub-scroll' : ''}`;
  const style: CSSProperties = fit
    ? { transform: fit.dy ? `translateY(${fit.dy}px)` : undefined, maxHeight: fit.maxH }
    : { visibility: 'hidden' };
  const Tag = as;
  return <Tag ref={ref as never} className={cls} style={style}>{children}</Tag>;
}

/** One list of rows: the menu itself, a submenu, or search results. Each
 *  list keeps which of its rows has its submenu open, so they nest. */
function MenuRows({ items, onClose, highlight, onHover }: {
  items: ContextMenuItem[]; onClose: () => void; highlight?: number; onHover?: (i: number) => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  // One column each for ticks and icons across the list, so a row without
  // one still lines up with the rows that have one.
  const rows = items.filter((i): i is RowItem => !isSep(i) && !isStrip(i));
  const tickCol = rows.some((r) => typeof r.checked === 'boolean');
  const iconCol = rows.some((r) => !!r.icon);
  return (
    <>
      {items.map((item, i) => {
        if (isSep(item)) return <li key={`sep${i}`} className="context-menu__separator" role="separator" />;
        if (isStrip(item)) return <Strip key={`strip${i}`} buttons={item.strip} onClose={onClose} />;
        const { label, icon, action, disabled, checked, submenu, flyout, tooltip, crumb } = item;
        const hasFlyout = !!submenu || !!flyout;
        return (
          <li
            key={`${crumb ?? ''}${label}`}
            className="context-menu__li"
            data-tooltip={tooltip}
            onMouseEnter={() => { setOpen(hasFlyout ? i : null); onHover?.(i); }}
          >
            <button
              className={`context-menu__item${highlight === i ? ' context-menu__item--hl' : ''}`}
              disabled={disabled}
              onMouseDown={(e) => {
                e.stopPropagation();
                if (!disabled && action && !hasFlyout) {
                  action();
                  onClose();
                }
              }}
            >
              {tickCol && (
                <span className="context-menu__check">{checked ? <CheckIcon size={14} weight="bold" /> : ''}</span>
              )}
              {iconCol && <span className="context-menu__icon">{icon}</span>}
              <span className="context-menu__label">
                {crumb && <span className="context-menu__crumb">{crumb} › </span>}
                {label}
              </span>
              {hasFlyout && <span className="context-menu__arrow"><CaretRightIcon size={12} weight="bold" /></span>}
            </button>
            {open === i && (
              submenu
                ? <SubBox as="ul"><MenuRows items={submenu} onClose={onClose} /></SubBox>
                : flyout
                  ? <SubBox as="div" flyout>{flyout(onClose)}</SubBox>
                  : null
            )}
          </li>
        );
      })}
    </>
  );
}

export function ContextMenu({ x, y, items, onClose }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLUListElement>(null);
  const [ready, setReady] = useState(false);
  const [pos, setPos] = useState({ left: x, top: y });
  const [query, setQuery] = useState('');
  const [hl, setHl] = useState(0);

  const searchable = useMemo(() => countRows(items) > SEARCH_FROM, [items]);
  const results = useMemo(() => searchMenu(items, query), [items, query]);
  const searching = query.trim() !== '';

  // Keep the whole menu on screen, measured rather than guessed; it moves up
  // or left only as far as it has to.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4));
    const top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4));
    setPos((p) => (p.left === left && p.top === top ? p : { left, top }));
  }, [x, y, items, query]);

  useEffect(() => {
    const raf = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Close on a pointer-down anywhere outside the menu — capture phase so it
  // also fires over the map canvas, which stops pointer propagation in the
  // bubble phase. The containment check keeps clicks on the menu's own items
  // (and submenus, which render inside it) from closing it before they run.
  useEffect(() => {
    function onDown(e: Event) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  const runHighlighted = () => {
    const r = results[hl];
    if (!r || r.disabled || !r.action || r.submenu || r.flyout) return;
    r.action();
    onClose();
  };

  return (
    <ul
      ref={ref}
      className={`context-menu${ready ? ' context-menu--ready' : ''}`}
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
    >
      {searchable && (
        <li className="context-menu__search">
          <MagnifyingGlassIcon size={14} weight="regular" aria-hidden="true" />
          <input
            // Typing goes here, not to the map's shortcuts. A fine pointer
            // only: on a touch screen it would pop the keyboard up.
            autoFocus={window.matchMedia?.('(pointer: fine)').matches}
            value={query}
            placeholder={t('ctxMenu.search')}
            aria-label={t('ctxMenu.search')}
            spellCheck={false}
            onChange={(e) => { setQuery(e.target.value); setHl(0); }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') { e.preventDefault(); if (query) setQuery(''); else onClose(); }
              else if (e.key === 'Enter') { e.preventDefault(); runHighlighted(); }
              else if (e.key === 'ArrowDown') { e.preventDefault(); setHl((h) => Math.min(h + 1, results.length - 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setHl((h) => Math.max(h - 1, 0)); }
            }}
          />
        </li>
      )}
      {searching
        ? (results.length
            ? <MenuRows key={query} items={results} onClose={onClose} highlight={hl} onHover={setHl} />
            : <li className="context-menu__empty">{t('ctxMenu.noMatch')}</li>)
        : <MenuRows items={items} onClose={onClose} />}
    </ul>
  );
}
