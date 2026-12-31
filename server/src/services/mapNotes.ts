// Map notes and drawings: the rules for one (routes/mapNotes.ts adds and
// changes them; services/mapBackup.ts and mapCopy.ts carry them between maps).

export const NOTE_KINDS = ['note', 'area', 'arrow'] as const;
export const NOTE_COLORS = ['yellow', 'green', 'blue', 'purple', 'red', 'grey'] as const;
export const MAX_NOTES_PER_MAP = 200;
export const MAX_NOTE_TEXT = 1000;
/** Map coordinates and sizes stay inside this, so a bad value can't fling one off. */
const MAX_COORD = 1_000_000;
export const MIN_SIZE = 20;
const MAX_SIZE = 20_000;

export type NoteKind = typeof NOTE_KINDS[number];

export interface MapNote {
  id: string; kind: NoteKind; x: number; y: number; w: number; h: number;
  text: string; color: string; createdBy: string | null; updatedBy: string | null;
  createdAt: string; updatedAt: string;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The fields a request may set, checked one by one; an error names the first bad one. */
export function cleanNoteFields(body: Record<string, unknown>, kind: NoteKind, partial: boolean): { ok: true; v: Partial<MapNote> } | { ok: false; error: string } {
  const v: Partial<MapNote> = {};
  for (const k of ['x', 'y'] as const) {
    if (!(k in body)) { if (!partial) return { ok: false, error: `${k} is required` }; continue; }
    if (!num(body[k]) || Math.abs(body[k] as number) > MAX_COORD) return { ok: false, error: `${k} must be a number` };
    v[k] = body[k] as number;
  }
  for (const k of ['w', 'h'] as const) {
    if (!(k in body)) { if (!partial) return { ok: false, error: `${k} is required` }; continue; }
    const n = body[k];
    // An arrow's w/h is the offset to its head, so it may point any way.
    const okSize = num(n) && (kind === 'arrow' ? Math.abs(n) <= MAX_SIZE : n >= MIN_SIZE && n <= MAX_SIZE);
    if (!okSize) return { ok: false, error: `${k} is out of range` };
    v[k] = n as number;
  }
  if (kind === 'arrow' && v.w !== undefined && v.h !== undefined && Math.hypot(v.w, v.h) < MIN_SIZE) {
    return { ok: false, error: 'An arrow needs some length' };
  }
  if ('text' in body) {
    if (typeof body.text !== 'string' || body.text.length > MAX_NOTE_TEXT) return { ok: false, error: `text must be at most ${MAX_NOTE_TEXT} characters` };
    v.text = body.text;
  }
  if ('color' in body) {
    if (!(NOTE_COLORS as readonly unknown[]).includes(body.color)) return { ok: false, error: 'Unknown colour' };
    v.color = body.color as string;
  }
  return { ok: true, v };
}

