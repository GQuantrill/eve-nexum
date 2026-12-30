import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { WrenchIcon } from '../../icons';
import { useClickOutside } from '../../hooks/useClickOutside';
import { useEscapeClose } from '../../hooks/useEscapeClose';

export interface ToolItem {
  id: string;
  label: string;
  icon: ReactNode;
  onClick: () => void;
}

/**
 * New layout (settings/layout.ts): the toolbar's tools that open a window
 * (WH types, kill log, jump planner, d-scan) under one Tools button, for a
 * shorter bar. Each item keeps its data-tour mark for the tour.
 */
export function ToolsMenu({ items }: { items: ToolItem[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  useClickOutside(open, wrapRef, () => setOpen(false));
  useEscapeClose(() => setOpen(false), open);
  return (
    <div className="tools-menu" ref={wrapRef} data-tour="toolsmenu">
      <button
        type="button"
        className={`toolbar__toggle toolbar__toggle--icon toolbar__toggle--prominent${open ? ' toolbar__toggle--on' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tooltip={t('settingsUi.tools')}
        aria-label={t('settingsUi.tools')}
      >
        <WrenchIcon size={18} weight="regular" />
      </button>
      {open && (
        // Own the pointer so a click here isn't read as a toolbar reorder.
        <div className="tools-menu__pop" role="menu" onPointerDown={(e) => e.stopPropagation()}>
          {items.map((it) => (
            <button key={it.id} type="button" role="menuitem" className="tools-menu__item" data-tour={it.id}
              onClick={() => { setOpen(false); it.onClick(); }}>
              {it.icon}
              <span>{it.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
