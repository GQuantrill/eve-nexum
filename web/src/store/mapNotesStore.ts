import { create } from 'zustand';
import { api } from '../api/client';
import { toast } from '../utils/toastStore';
import i18n from 'i18next';
import { useMapStore } from './mapStore';

// Map notes and drawings (server/src/routes/mapNotes.ts): sticky notes,
// shaded areas and arrows, shared live with everyone on the map. Changes
// show at once and are sent behind; a refused one is put back.

export type MapNoteKind = 'note' | 'area' | 'arrow';
export const NOTE_COLORS = ['yellow', 'green', 'blue', 'purple', 'red', 'grey'] as const;
export type NoteColor = typeof NOTE_COLORS[number];

export interface MapNote {
  id: string;
  kind: MapNoteKind;
  /** Top-left in map coordinates; for an arrow, its tail. */
  x: number;
  y: number;
  /** Size; for an arrow, the offset from tail to head. */
  w: number;
  h: number;
  text: string;
  color: NoteColor;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A new one's size where it lands. */
export const NOTE_DEFAULTS: Record<MapNoteKind, { w: number; h: number; color: NoteColor }> = {
  note:  { w: 200, h: 110, color: 'yellow' },
  area:  { w: 420, h: 260, color: 'blue' },
  arrow: { w: 160, h: 0, color: 'red' },
};

interface State {
  mapId: string | null;
  notes: Record<string, MapNote>;
  /** Hidden for this pilot until reload (the empty-map right-click menu). */
  hidden: boolean;
  /** The one being written in, so it opens with its text box. */
  editingId: string | null;
  setHidden: (h: boolean) => void;
  setEditing: (id: string | null) => void;
  load: (mapId: string | null) => Promise<void>;
  add: (kind: MapNoteKind, x: number, y: number, by: string | null) => void;
  update: (id: string, patch: Partial<Pick<MapNote, 'x' | 'y' | 'w' | 'h' | 'text' | 'color'>>, undoable?: boolean) => void;
  /** Moves it here only: the drag sends the end place once, with update. */
  moveLocal: (id: string, patch: Partial<Pick<MapNote, 'x' | 'y' | 'w' | 'h'>>) => void;
  remove: (id: string, undoable?: boolean) => void;
  applyRemote: (e: { type: string; note?: MapNote; id?: string }) => void;
  /** Puts back a removed one, same id (undo). */
  restore: (note: MapNote) => Promise<void>;
}

/** Ctrl+Z on the map takes these back too, in turn with everything else. A
 *  step belongs to the map it was made on: it isn't saved if the pilot has
 *  switched maps by the time the change is answered, and does nothing on
 *  another map. */
const pushUndo = (mapId: string, run: () => Promise<void>) => {
  if (useMapNotesStore.getState().mapId !== mapId) return;
  useMapStore.getState().pushUndo({
    type: 'run',
    run: async () => { if (useMapNotesStore.getState().mapId === mapId) await run(); },
  });
};

const failed = () => toast.error(i18n.t('mapNotes.saveFailed'));

export const useMapNotesStore = create<State>()((set, get) => ({
  mapId: null,
  notes: {},
  hidden: false,
  editingId: null,
  setHidden: (hidden) => set({ hidden }),
  setEditing: (editingId) => set({ editingId }),

  load: async (mapId) => {
    set({ mapId, notes: {}, editingId: null });
    if (!mapId) return;
    try {
      const rows = await api<MapNote[]>(`/api/maps/${mapId}/notes`);
      if (get().mapId !== mapId) return;
      set({ notes: Object.fromEntries(rows.map((n) => [n.id, n])) });
    } catch { /* the map still works without them */ }
  },

  add: (kind, x, y, by) => {
    const mapId = get().mapId;
    if (!mapId) return;
    const d = NOTE_DEFAULTS[kind];
    const now = new Date().toISOString();
    const note: MapNote = {
      id: crypto.randomUUID(), kind, x, y, w: d.w, h: d.h, text: '', color: d.color,
      createdBy: by, updatedBy: by, createdAt: now, updatedAt: now,
    };
    set((s) => ({ notes: { ...s.notes, [note.id]: note }, editingId: kind === 'arrow' ? null : note.id }));
    api<MapNote>(`/api/maps/${mapId}/notes`, {
      method: 'POST',
      body: JSON.stringify({ id: note.id, kind, x, y, w: note.w, h: note.h, color: note.color }),
    })
      .then((saved) => {
        set((s) => (s.notes[saved.id] ? { notes: { ...s.notes, [saved.id]: { ...saved, text: s.notes[saved.id].text } } } : s));
        pushUndo(mapId, async () => { get().remove(note.id, false); });
      })
      .catch(() => {
        set((s) => { const { [note.id]: _gone, ...rest } = s.notes; void _gone; return { notes: rest }; });
        failed();
      });
  },

  moveLocal: (id, patch) => set((s) => (s.notes[id] ? { notes: { ...s.notes, [id]: { ...s.notes[id], ...patch } } } : s)),

  update: (id, patch, undoable = true) => {
    const { mapId, notes } = get();
    const before = notes[id];
    if (!mapId || !before) return;
    set((s) => ({ notes: { ...s.notes, [id]: { ...s.notes[id], ...patch } } }));
    api<MapNote>(`/api/maps/${mapId}/notes/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
      .then((saved) => {
        set((s) => (s.notes[id] ? { notes: { ...s.notes, [id]: { ...s.notes[id], updatedBy: saved.updatedBy, updatedAt: saved.updatedAt } } } : s));
        if (undoable) {
          const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof typeof patch]])) as typeof patch;
          pushUndo(mapId, async () => { get().update(id, prev, false); });
        }
      })
      .catch(() => { set((s) => ({ notes: { ...s.notes, [id]: before } })); failed(); });
  },

  remove: (id, undoable = true) => {
    const { mapId, notes } = get();
    const before = notes[id];
    if (!mapId || !before) return;
    set((s) => { const { [id]: _gone, ...rest } = s.notes; void _gone; return { notes: rest, editingId: s.editingId === id ? null : s.editingId }; });
    api(`/api/maps/${mapId}/notes/${id}`, { method: 'DELETE' })
      .then(() => { if (undoable) pushUndo(mapId, () => get().restore(before)); })
      .catch(() => { set((s) => ({ notes: { ...s.notes, [id]: before } })); failed(); });
  },

  restore: async (note) => {
    const mapId = get().mapId;
    if (!mapId) return;
    set((s) => ({ notes: { ...s.notes, [note.id]: note } }));
    try {
      const { id, kind, x, y, w, h, text, color } = note;
      const saved = await api<MapNote>(`/api/maps/${mapId}/notes`, { method: 'POST', body: JSON.stringify({ id, kind, x, y, w, h, text, color }) });
      set((s) => ({ notes: { ...s.notes, [saved.id]: saved } }));
    } catch {
      set((s) => { const { [note.id]: _gone, ...rest } = s.notes; void _gone; return { notes: rest }; });
      failed();
    }
  },

  applyRemote: (e) => {
    if (e.type === 'note.upsert' && e.note) {
      const n = e.note;
      set((s) => ({ notes: { ...s.notes, [n.id]: n } }));
    } else if (e.type === 'note.remove' && e.id) {
      const id = e.id;
      set((s) => { const { [id]: _gone, ...rest } = s.notes; void _gone; return { notes: rest }; });
    }
  },
}));
