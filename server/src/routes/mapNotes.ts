// Map notes and drawings: sticky notes, shaded areas and arrows on a map,
// shared live with everyone on it (map-tools-design.md, tool 6).
//
// They're map content, like signatures: whoever can write a map's content
// can add, move and remove them, and a map's layout lock leaves them open.
// People only: an API key can't change them. They stay out of public share
// links (only the signed-in GET below serves them).
import { randomUUID } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { db } from '../db.js';
import { authUser } from '../middleware/authContext.js';
import { publishToMap } from '../services/mapEvents.js';
import { recordMapAudit } from '../services/mapAudit.js';

export const NOTE_KINDS = ['note', 'area', 'arrow'] as const;
export const NOTE_COLORS = ['yellow', 'green', 'blue', 'purple', 'red', 'grey'] as const;
export const MAX_NOTES_PER_MAP = 200;
export const MAX_NOTE_TEXT = 1000;
/** Map coordinates and sizes stay inside this, so a bad value can't fling one off. */
const MAX_COORD = 1_000_000;
const MIN_SIZE = 20;
const MAX_SIZE = 20_000;

type Kind = typeof NOTE_KINDS[number];

export interface MapNote {
  id: string; kind: Kind; x: number; y: number; w: number; h: number;
  text: string; color: string; createdBy: string | null; updatedBy: string | null;
  createdAt: string; updatedAt: string;
}

const SELECT = `id, kind, x, y, w, h, text, color, created_by AS "createdBy", updated_by AS "updatedBy",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The fields a request may set, checked one by one; an error names the first bad one. */
export function cleanNoteFields(body: Record<string, unknown>, kind: Kind, partial: boolean): { ok: true; v: Partial<MapNote> } | { ok: false; error: string } {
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

/** Its words, quoted and cut short, for the map history ('' when it has none). */
function subjectOf(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t ? `“${t.length > 40 ? `${t.slice(0, 40)}…` : t}”` : '';
}

interface Deps {
  getMapAccess: (mapId: string, req: Request) => Promise<unknown>;
  requireMapContentWrite: (res: Response, mapId: string, req: Request) => Promise<unknown>;
}

export function registerMapNotes(router: Router, deps: Deps): void {
  async function requireWrite(res: Response, mapId: string, req: Request): Promise<boolean> {
    if (!(await deps.requireMapContentWrite(res, mapId, req))) return false;
    if (authUser(req).apiScope) { res.status(403).json({ error: 'API keys cannot change map notes' }); return false; }
    return true;
  }
  const actor = (req: Request) => req.get('x-client-id') ?? null;

  router.get('/:mapId/notes', async (req, res) => {
    const { mapId } = req.params;
    if (!(await deps.getMapAccess(mapId, req))) { res.status(404).json({ error: 'Map not found' }); return; }
    const { rows } = await db.query(`SELECT ${SELECT} FROM map_notes WHERE map_id = $1 ORDER BY created_at`, [mapId]);
    res.json(rows);
  });

  router.post('/:mapId/notes', async (req, res) => {
    const { mapId } = req.params;
    if (!(await requireWrite(res, mapId, req))) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!(NOTE_KINDS as readonly unknown[]).includes(body.kind)) { res.status(400).json({ error: 'kind must be note, area or arrow' }); return; }
    const kind = body.kind as Kind;
    const c = cleanNoteFields(body, kind, false);
    if (!c.ok) { res.status(400).json({ error: c.error }); return; }
    const { rows: [count] } = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM map_notes WHERE map_id = $1`, [mapId]);
    if (count.n >= MAX_NOTES_PER_MAP) { res.status(409).json({ error: 'too_many_notes', message: `A map holds at most ${MAX_NOTES_PER_MAP} notes and drawings.` }); return; }
    // The client may name the id, so its optimistic copy and the saved one match.
    const id = typeof body.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : randomUUID();
    const who = authUser(req);
    const name = who.characterName ?? null;
    const { rows } = await db.query<MapNote>(
      `INSERT INTO map_notes (id, map_id, kind, x, y, w, h, text, color, created_by_user_id, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
       ON CONFLICT (id) DO NOTHING
       RETURNING ${SELECT}`,
      [id, mapId, kind, c.v.x, c.v.y, c.v.w, c.v.h, c.v.text ?? '', c.v.color ?? 'yellow', who.userId ?? null, name],
    );
    if (!rows[0]) { res.status(409).json({ error: 'That note already exists' }); return; }
    publishToMap(mapId, { type: 'note.upsert', actor: actor(req), note: rows[0] });
    recordMapAudit(req, mapId, { action: `${kind}.add`, subject: subjectOf(rows[0].text), targetId: id });
    res.status(201).json(rows[0]);
  });

  router.patch('/:mapId/notes/:noteId', async (req, res) => {
    const { mapId, noteId } = req.params;
    if (!(await requireWrite(res, mapId, req))) return;
    const { rows: [cur] } = await db.query<{ kind: Kind; w: number; h: number }>(
      `SELECT kind, w, h FROM map_notes WHERE id = $1 AND map_id = $2`, [noteId, mapId]);
    if (!cur) { res.status(404).json({ error: 'Note not found' }); return; }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const c = cleanNoteFields(body, cur.kind, true);
    if (!c.ok) { res.status(400).json({ error: c.error }); return; }
    // An arrow's length is checked on what it ends up as.
    if (cur.kind === 'arrow' && Math.hypot(c.v.w ?? cur.w, c.v.h ?? cur.h) < MIN_SIZE) { res.status(400).json({ error: 'An arrow needs some length' }); return; }
    const fields = Object.keys(c.v) as Array<keyof MapNote>;
    if (fields.length === 0) { res.status(400).json({ error: 'Nothing to change' }); return; }
    const sets = fields.map((f, i) => `${f} = $${i + 3}`);
    const { rows } = await db.query<MapNote>(
      `UPDATE map_notes SET ${sets.join(', ')}, updated_by = $${fields.length + 3}, updated_at = NOW()
        WHERE id = $1 AND map_id = $2 RETURNING ${SELECT}`,
      [noteId, mapId, ...fields.map((f) => c.v[f]), authUser(req).characterName ?? null],
    );
    if (!rows[0]) { res.status(404).json({ error: 'Note not found' }); return; }
    publishToMap(mapId, { type: 'note.upsert', actor: actor(req), note: rows[0] });
    // Moving one is everyday layout, not history worth keeping; the words are.
    if (fields.some((f) => f === 'text' || f === 'color')) {
      recordMapAudit(req, mapId, { action: `${cur.kind}.update`, subject: subjectOf(rows[0].text), targetId: noteId, details: { fields } });
    }
    res.json(rows[0]);
  });

  router.delete('/:mapId/notes/:noteId', async (req, res) => {
    const { mapId, noteId } = req.params;
    if (!(await requireWrite(res, mapId, req))) return;
    const { rows } = await db.query<{ kind: string; text: string }>(
      `DELETE FROM map_notes WHERE id = $1 AND map_id = $2 RETURNING kind, text`, [noteId, mapId]);
    if (!rows[0]) { res.status(404).json({ error: 'Note not found' }); return; }
    publishToMap(mapId, { type: 'note.remove', actor: actor(req), id: noteId });
    recordMapAudit(req, mapId, { action: `${rows[0].kind}.remove`, subject: subjectOf(rows[0].text), targetId: noteId });
    res.status(204).end();
  });
}
