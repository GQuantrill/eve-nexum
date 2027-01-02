import i18n from 'i18next';
import { api } from '../api/client';
import type { Signature } from '../types';
import { useMapStore, type UndoCommand } from '../store/mapStore';
import { cancelSigRemoval, isSigRemovalPending } from '../store/sigRemovalQueue';
import { toast } from './toastStore';

// Undo for a signature paste, and the check that stops a scan landing on the
// wrong system in the first place.
//
// A paste copied in the wrong place (a scan from the system you just left,
// or one copied by a character the map isn't tracking) used to be final: it
// added the wrong rows, and in overwrite mode marked every real one for
// removal. Ctrl+Z only covered the map. Now a paste is one undo step, on the
// same stack as the map's own edits.

/** What one paste did to one system, enough to put it back. */
export interface SigPasteRecord {
  mapId:    string;
  systemId: string;
  /** Row ids the paste created. */
  created:  string[];
  /** Rows the paste changed, with what those fields held before. */
  updated:  { id: string; prev: Partial<Signature> }[];
  /** Rows the paste marked for removal (or removed at once). */
  removed:  Signature[];
  /** When it was pasted (ms). */
  at:       number;
  /** Map undo steps a removal led to (a wormhole link severed when the sig
   *  backing it went), undone along with the paste. */
  linked?:  UndoCommand[];
}

/** The paste each removed row belongs to, while its undo may still be used.
 *  Bounded: only the latest pastes matter. */
const byRemovedRow = new Map<string, SigPasteRecord>();
const MAX_TRACKED = 500;

/**
 * Run `fn` (what a row's removal sets off on the map) and, when that row was
 * removed by a paste, move the undo steps it pushed into that paste's own
 * step. One Ctrl+Z then brings the sigs AND their links back, instead of the
 * first one only mending a link the user never touched.
 */
export function adoptRemovalSideEffects(sigRowId: string, fn: () => void): void {
  const r = byRemovedRow.get(sigRowId);
  const before = useMapStore.getState().undoStack;
  fn();
  if (!r) return;
  const after = useMapStore.getState().undoStack;
  const added = after.filter((c) => !before.includes(c));
  if (!added.length) return;
  useMapStore.setState({ undoStack: after.filter((c) => !added.includes(c)) });
  r.linked = [...(r.linked ?? []), ...added];
}

/** A sig's scan id plus the fields a POST can set: what a removed row is
 *  brought back with. */
const RESTORE_FIELDS = [
  'sigId', 'sigType', 'name', 'notes', 'whType', 'whLeadsTo', 'ghostType', 'massStatus', 'timeStatus',
] as const;

/** The fields of `sig` that `updates` would change, as they are now. */
export function previousValues(sig: Signature, updates: Partial<Signature>): Partial<Signature> {
  const prev: Record<string, unknown> = {};
  for (const k of Object.keys(updates) as (keyof Signature)[]) {
    if (updates[k] !== sig[k]) prev[k] = sig[k] ?? '';
  }
  return prev as Partial<Signature>;
}

/** How few scanned sigs a system (and a paste) need before a paste that
 *  shares none of them is questioned. Below this a partial copy, or a system
 *  whose few sigs all despawned, is too likely. */
export const MISMATCH_MIN = 3;

/**
 * Whether a paste looks like it's from another system: the system already
 * holds a few sigs scanned since the last downtime and the paste has a few, but not one scan id is in
 * both. Scan ids are random per system, so a full scan of the same system
 * always shares some.
 */
/** The last EVE downtime (11:00 UTC) at or before `now`. */
export function lastDowntime(now: number = Date.now()): number {
  const d = new Date(now);
  d.setUTCHours(11, 0, 0, 0);
  return d.getTime() > now ? d.getTime() - 86_400_000 : d.getTime();
}

export function looksLikeOtherSystem(existing: Signature[], pastedIds: string[], now: number = Date.now()): boolean {
  // Only signatures scanned or changed since the last downtime count. After
  // downtime most of a system's signatures are new, so a correct first scan
  // of the day shares no id with yesterday's list; asking then was noise.
  const since = lastDowntime(now);
  const fresh = existing.filter((s) => {
    const t = Date.parse(s.updatedAt || s.createdAt);
    return Number.isFinite(t) && t >= since;
  });
  const have = new Set(fresh.map((s) => s.sigId.toUpperCase()).filter(Boolean));
  const pasted = new Set(pastedIds.map((id) => id.toUpperCase()));
  if (have.size < MISMATCH_MIN || pasted.size < MISMATCH_MIN) return false;
  for (const id of pasted) if (have.has(id)) return false;
  return true;
}

/** Whether the paste changed anything worth an undo step. */
export function pasteChanged(r: SigPasteRecord): boolean {
  return r.created.length > 0 || r.updated.length > 0 || r.removed.length > 0;
}

/**
 * Put a paste back: removals still waiting are called off, rows already
 * removed come back (with a new age: the server stamps a new row), rows the
 * paste added go, and the fields it filled in get their old values.
 */
export async function undoSigPaste(r: SigPasteRecord): Promise<void> {
  const { activeMapId, bumpSigRev } = useMapStore.getState();
  if (activeMapId !== r.mapId) return;
  const base = `/api/maps/${r.mapId}/systems/${r.systemId}/signatures`;

  const waiting: Signature[] = [];
  for (const s of r.removed) {
    if (isSigRemovalPending(s.id)) cancelSigRemoval(s.id); else waiting.push(s);
  }
  // Of the rest, only the ones really deleted come back: one kept by hand
  // (or whose delete failed) is still there.
  let gone = waiting;
  if (waiting.length) {
    const now = await api<Signature[]>(base).catch(() => null);
    if (now) {
      const have = new Set(now.map((s) => s.id));
      gone = waiting.filter((s) => !have.has(s.id));
    }
  }
  // The paste's own field changes are sent half a second after it (the pane
  // batches edits); let them land first so they don't redo what this undoes.
  const wait = 800 - (Date.now() - r.at);
  if (wait > 0 && r.updated.length) await new Promise((res) => setTimeout(res, wait));

  const results = await Promise.all([
    ...r.created.map((id) => api(`${base}/${id}`, { method: 'DELETE' }).then(() => true, () => false)),
    ...r.updated.map((u) => api(`${base}/${u.id}`, { method: 'PATCH', body: JSON.stringify(u.prev) })
      .then(() => true, () => false)),
    ...gone.map((s) => {
      const body = Object.fromEntries(RESTORE_FIELDS.map((k) => [k, s[k] ?? '']));
      return api(base, { method: 'POST', body: JSON.stringify(body) }).then(() => true, () => false);
    }),
  ]);
  // Then the links those removals severed.
  for (const cmd of [...(r.linked ?? [])].reverse()) {
    await useMapStore.getState().applyUndoCommand(cmd).catch(() => results.push(false));
  }
  r.linked = [];
  for (const s of r.removed) if (byRemovedRow.get(s.id) === r) byRemovedRow.delete(s.id);
  // The pane on this system (if any) re-reads it; elsewhere it's read on the
  // next visit anyway.
  bumpSigRev(r.systemId);
  if (results.every(Boolean)) toast.success(i18n.t('signatures.pasteUndone'));
  else toast.error(i18n.t('signatures.pasteUndoFailed'));
}

/** Put a paste on the undo stack. Returns the step, for an Undo button. */
export function pushSigPasteUndo(r: SigPasteRecord): UndoCommand {
  const cmd: UndoCommand = { type: 'run', run: () => undoSigPaste(r) };
  useMapStore.getState().pushUndo(cmd);
  for (const s of r.removed) {
    byRemovedRow.delete(s.id);
    byRemovedRow.set(s.id, r);
  }
  while (byRemovedRow.size > MAX_TRACKED) byRemovedRow.delete(byRemovedRow.keys().next().value!);
  return cmd;
}

/** Undo this step now, wherever it is on the stack (an Undo button on a toast
 *  that's still up after later edits). Does nothing once it's been undone. */
export async function undoStep(cmd: UndoCommand): Promise<void> {
  const stack = useMapStore.getState().undoStack;
  if (!stack.includes(cmd)) return;
  useMapStore.setState({ undoStack: stack.filter((c) => c !== cmd) });
  if (cmd.type === 'run') await cmd.run();
}
