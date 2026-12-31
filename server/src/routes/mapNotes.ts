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
import { NOTE_KINDS, MAX_NOTES_PER_MAP, cleanNoteFields, MIN_SIZE, type MapNote, type NoteKind } from '../services/mapNotes.js';

export { MAX_NOTES_PER_MAP };

const SELECT = `id, kind, x, y, w, h, text, color, created_by AS "createdBy", updated_by AS "updatedBy",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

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
    const kind = body.kind as NoteKind;
    const c = cleanNoteFields(body, kind, false);
    if (!c.ok) { res.status(400).json({ error: c.error }); return; }
    // The client may name the id, so its optimistic copy and the saved one match.
    const id = typeof body.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : randomUUID();
    const who = authUser(req);
    const name = who.characterName ?? null;
    // The cap is checked in the insert itself, under a per-map lock, so a burst
    // of adds at once can't all see room and go over it.
    const client = await db.connect();
    let rows: MapNote[];
    let full = false;
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('map_notes:' || $1))`, [mapId]);
      const { rows: [count] } = await client.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM map_notes WHERE map_id = $1`, [mapId]);
      full = count.n >= MAX_NOTES_PER_MAP;
      ({ rows } = full ? { rows: [] } : await client.query<MapNote>(
        `INSERT INTO map_notes (id, map_id, kind, x, y, w, h, text, color, created_by_user_id, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
         ON CONFLICT (id) DO NOTHING
         RETURNING ${SELECT}`,
        [id, mapId, kind, c.v.x, c.v.y, c.v.w, c.v.h, c.v.text ?? '', c.v.color ?? 'yellow', who.userId ?? null, name],
      ));
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    if (full) { res.status(409).json({ error: 'too_many_notes', message: `A map holds at most ${MAX_NOTES_PER_MAP} notes and drawings.` }); return; }
    if (!rows[0]) { res.status(409).json({ error: 'That note already exists' }); return; }
    publishToMap(mapId, { type: 'note.upsert', actor: actor(req), note: rows[0] });
    recordMapAudit(req, mapId, { action: `${kind}.add`, subject: subjectOf(rows[0].text), targetId: id });
    res.status(201).json(rows[0]);
  });

  router.patch('/:mapId/notes/:noteId', async (req, res) => {
    const { mapId, noteId } = req.params;
    if (!(await requireWrite(res, mapId, req))) return;
    const { rows: [cur] } = await db.query<{ kind: NoteKind; w: number; h: number }>(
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
