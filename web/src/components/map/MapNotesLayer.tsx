import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useReactFlow, useStore } from '@xyflow/react';
import { useMapNotesStore, NOTE_COLORS, type MapNote, type NoteColor } from '../../store/mapNotesStore';
import { useMapStore } from '../../store/mapStore';
import { useCanEditContent } from '../../hooks/useCanEditContent';
import { useShareMode } from '../../context/ShareModeContext';
import { ContextMenu, type ContextMenuItem } from '../ui/ContextMenu';
import { PencilSimpleIcon, TrashIcon } from '../../icons';
import '../../styles/mapNotes.css';

// Map notes and drawings (store/mapNotesStore.ts): drawn inside React Flow's
// viewport, so they pan and zoom with the map, behind the links and systems
// (z-index -1 in the viewport): areas at the back, then arrows and notes.
// Each element takes .nopan so dragging one doesn't pan the map.

const NOTE_HEX: Record<NoteColor, string> = {
  yellow: '#e8c547', green: '#4dd9ac', blue: '#5a9af8', purple: '#b57bff', red: '#e25a5a', grey: '#9aa7bd',
};

type Grab = { kind: 'move' | 'size' | 'tail' | 'head'; px: number; py: number; n: MapNote; moved: boolean };

/** "Added by X, 3h ago · edited by Y" for the hover text. */
function byline(n: MapNote, t: TFunction): string {
  const when = (iso: string) => new Date(iso).toLocaleString();
  const parts = [t('mapNotes.addedBy', { who: n.createdBy ?? t('audit.unknownPilot'), when: when(n.createdAt) })];
  if (n.updatedAt !== n.createdAt && n.updatedBy) parts.push(t('mapNotes.editedBy', { who: n.updatedBy, when: when(n.updatedAt) }));
  return parts.join(' · ');
}

export function MapNotesLayer() {
  const { t } = useTranslation();
  const activeMapId = useMapStore((s) => s.activeMapId);
  const { isShareMode } = useShareMode();
  const canEdit = useCanEditContent() && !isShareMode;
  const notes = useMapNotesStore((s) => s.notes);
  const hidden = useMapNotesStore((s) => s.hidden);
  const editingId = useMapNotesStore((s) => s.editingId);
  const { getZoom } = useReactFlow();
  const viewport = useStore((s) => s.domNode?.querySelector('.react-flow__viewport') ?? null);
  const grab = useRef<Grab | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);

  // Share links never load them (the route needs a signed-in pilot).
  useEffect(() => {
    void useMapNotesStore.getState().load(isShareMode ? null : activeMapId);
  }, [activeMapId, isShareMode]);

  if (!viewport || hidden) return null;
  const list = Object.values(notes);
  if (list.length === 0 && !menu) return null;

  const st = useMapNotesStore.getState;

  const startGrab = (n: MapNote, kind: Grab['kind']) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || !canEdit || editingId === n.id) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    grab.current = { kind, px: e.clientX, py: e.clientY, n, moved: false };
  };
  const onMove = (e: ReactPointerEvent) => {
    const g = grab.current;
    if (!g) return;
    const z = getZoom() || 1;
    const dx = (e.clientX - g.px) / z;
    const dy = (e.clientY - g.py) / z;
    if (!g.moved && Math.hypot(dx * z, dy * z) < 3) return;
    g.moved = true;
    const n = g.n;
    if (g.kind === 'move') st().moveLocal(n.id, { x: n.x + dx, y: n.y + dy });
    else if (g.kind === 'size') st().moveLocal(n.id, { w: Math.max(60, n.w + dx), h: Math.max(40, n.h + dy) });
    else if (g.kind === 'head') st().moveLocal(n.id, { w: n.w + dx, h: n.h + dy });
    else st().moveLocal(n.id, { x: n.x + dx, y: n.y + dy, w: n.w - dx, h: n.h - dy });
  };
  const endGrab = () => {
    const g = grab.current;
    grab.current = null;
    if (!g?.moved) return;
    const now = st().notes[g.n.id];
    if (!now) return;
    // An arrow shrunk to almost nothing goes back to how it was.
    if (now.kind === 'arrow' && Math.hypot(now.w, now.h) < 20) {
      st().moveLocal(now.id, { x: g.n.x, y: g.n.y, w: g.n.w, h: g.n.h });
      return;
    }
    const r = (v: number) => Math.round(v);
    st().update(now.id, { x: r(now.x), y: r(now.y), w: r(now.w), h: r(now.h) });
  };
  const pointer = { onPointerMove: onMove, onPointerUp: endGrab, onPointerCancel: endGrab };

  const openMenu = (n: MapNote) => (e: React.MouseEvent) => {
    if (!canEdit) return;
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, id: n.id });
  };
  const startEdit = (n: MapNote) => (e: React.MouseEvent) => {
    if (!canEdit) return;
    e.stopPropagation();
    st().setEditing(n.id);
  };

  const editor = (n: MapNote, className: string): ReactNode => (
    <NoteEditor
      key={`edit-${n.id}`}
      className={className}
      text={n.text}
      placeholder={t(`mapNotes.placeholder.${n.kind}`)}
      onDone={(text) => {
        st().setEditing(null);
        if (text !== null && text !== n.text) st().update(n.id, { text });
      }}
    />
  );

  const areas = list.filter((n) => n.kind === 'area');
  const others = list.filter((n) => n.kind !== 'area');
  const c = (n: MapNote) => NOTE_HEX[n.color] ?? NOTE_HEX.yellow;

  const menuNote = menu ? notes[menu.id] : undefined;
  const menuItems: ContextMenuItem[] = menuNote ? [
    { label: t('mapNotes.editText'), icon: <PencilSimpleIcon size={16} weight="regular" />, action: () => st().setEditing(menuNote.id) },
    {
      label: t('mapNotes.colour'),
      icon: <span className="intel-swatch" style={{ background: c(menuNote) }} aria-hidden="true" />,
      submenu: NOTE_COLORS.map((col) => ({
        label: t(`mapNotes.colours.${col}`),
        icon: <span className="intel-swatch" style={{ background: NOTE_HEX[col] }} aria-hidden="true" />,
        checked: menuNote.color === col,
        action: () => st().update(menuNote.id, { color: col }),
      })),
    },
    { separator: true },
    { label: t(`mapNotes.remove.${menuNote.kind}`), icon: <TrashIcon size={16} weight="regular" color="#e25a5a" />, action: () => st().remove(menuNote.id) },
  ] : [];

  return (
    <>
      {createPortal(
        <div className={`map-notes${canEdit ? ' map-notes--edit' : ''}`}>
          {areas.map((n) => (
            <div key={n.id} className="map-note-area" style={{ left: n.x, top: n.y, width: n.w, height: n.h, '--note-c': c(n) } as React.CSSProperties}>
              <div
                className="map-note-area__tab nopan"
                data-tooltip={byline(n, t)}
                onPointerDown={startGrab(n, 'move')}
                onDoubleClick={startEdit(n)}
                onContextMenu={openMenu(n)}
                {...pointer}
              >
                {editingId === n.id ? editor(n, 'map-note-area__input') : (n.text || t('mapNotes.untitledArea'))}
              </div>
              {canEdit && <div className="map-note__size nopan" onPointerDown={startGrab(n, 'size')} {...pointer} />}
            </div>
          ))}
          {others.map((n) => n.kind === 'arrow' ? (
            <Arrow
              key={n.id}
              n={n}
              color={c(n)}
              canEdit={canEdit}
              tip={byline(n, t)}
              onGrab={(k) => startGrab(n, k)}
              onMenu={openMenu(n)}
              pointer={pointer}
              label={editingId === n.id ? editor(n, 'map-note-arrow__input') : n.text}
            />
          ) : (
            <div
              key={n.id}
              className="map-note nopan"
              style={{ left: n.x, top: n.y, width: n.w, minHeight: n.h, '--note-c': c(n) } as React.CSSProperties}
              data-tooltip={editingId === n.id ? undefined : byline(n, t)}
              onPointerDown={startGrab(n, 'move')}
              onDoubleClick={startEdit(n)}
              onContextMenu={openMenu(n)}
              {...pointer}
            >
              {editingId === n.id
                ? editor(n, 'map-note__input')
                : <div className="map-note__text">{n.text || <span className="map-note__empty">{t('mapNotes.empty')}</span>}</div>}
              {canEdit && <div className="map-note__size" onPointerDown={startGrab(n, 'size')} />}
            </div>
          ))}
        </div>,
        viewport,
      )}
      {/* Fixed-position menus can't sit in the transformed viewport. */}
      {menu && menuNote && createPortal(
        <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />,
        document.body,
      )}
    </>
  );
}

function Arrow({ n, color, canEdit, tip, onGrab, onMenu, pointer, label }: {
  n: MapNote; color: string; canEdit: boolean; tip: string;
  onGrab: (k: Grab['kind']) => (e: ReactPointerEvent) => void;
  onMenu: (e: React.MouseEvent) => void;
  pointer: Record<string, (e: ReactPointerEvent) => void>;
  label: ReactNode;
}) {
  const pad = 14;
  const minX = Math.min(0, n.w) - pad;
  const minY = Math.min(0, n.h) - pad;
  const width = Math.abs(n.w) + pad * 2;
  const height = Math.abs(n.h) + pad * 2;
  const tx = -minX, ty = -minY;            // tail inside the box
  const hx = tx + n.w, hy = ty + n.h;      // head
  const len = Math.hypot(n.w, n.h) || 1;
  const ux = n.w / len, uy = n.h / len;
  const head = 12;
  const p1 = `${hx - ux * head - uy * head * 0.55},${hy - uy * head + ux * head * 0.55}`;
  const p2 = `${hx - ux * head + uy * head * 0.55},${hy - uy * head - ux * head * 0.55}`;
  return (
    <div className="map-note-arrow" style={{ left: n.x + minX, top: n.y + minY, width, height, '--note-c': color } as React.CSSProperties}>
      <svg width={width} height={height}>
        <line className="map-note-arrow__line" x1={tx} y1={ty} x2={hx - ux * 4} y2={hy - uy * 4} />
        <polygon className="map-note-arrow__head" points={`${hx},${hy} ${p1} ${p2}`} />
        <line
          className="map-note-arrow__hit nopan"
          x1={tx} y1={ty} x2={hx} y2={hy}
          data-tooltip={tip}
          onPointerDown={onGrab('move')}
          onContextMenu={onMenu}
          {...pointer}
        />
        {canEdit && <>
          <circle className="map-note-arrow__end nopan" cx={tx} cy={ty} r={6} onPointerDown={onGrab('tail')} {...pointer} />
          <circle className="map-note-arrow__end nopan" cx={hx} cy={hy} r={6} onPointerDown={onGrab('head')} {...pointer} />
        </>}
      </svg>
      {label && (
        <div className="map-note-arrow__label nopan" style={{ left: (tx + hx) / 2, top: (ty + hy) / 2 }} onContextMenu={onMenu}>
          {label}
        </div>
      )}
    </div>
  );
}

/** The text box: Enter or clicking away saves, Shift+Enter is a new line,
 *  Esc drops the change. */
function NoteEditor({ text, placeholder, className, onDone }: {
  text: string; placeholder: string; className: string; onDone: (text: string | null) => void;
}) {
  const [v, setV] = useState(text);
  const done = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  // Opened from a menu, the rest of that click lands on the map just after
  // and takes the focus: for a moment, take it back instead of closing.
  const settled = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    const id = setTimeout(() => { settled.current = true; }, 350);
    return () => clearTimeout(id);
  }, []);
  // Trailing spaces and blank lines go; they only make the note taller.
  const finish = (val: string | null) => { if (done.current) return; done.current = true; onDone(val === null ? null : val.trimEnd()); };
  return (
    <textarea
      className={`${className} nopan nowheel`}
      ref={ref}
      value={v}
      maxLength={1000}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={(e) => {
        if (!settled.current) { const el = e.currentTarget; setTimeout(() => el.focus(), 0); return; }
        finish(v);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); finish(null); }
        else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(v); }
      }}
    />
  );
}
