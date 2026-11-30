import type { Request, Response } from 'express';
import { subscribeMap } from './mapEvents.js';
import { presenceSnapshot, removePresence } from './presence.js';
import { subscribeUser } from './userEvents.js';

// Wire an Express response up as a Server-Sent Events stream of a map's live
// edits. The CALLER is responsible for access-checking the map first; this just
// opens the stream. Shared by the cookie route (/api/maps/:id/events) and the
// API-key route (/api/v1/maps/:id/events) so both behave identically.
//
// Safe for headless (API-key) clients: presence is only ever *read* here
// (the snapshot) and the close-time presence cleanup is guarded on a session
// character, of which a key client has none.
//
// Open streams per user, so taking a user's access away also cuts them off:
// access is checked when a stream opens, and a stream can stay open for days.
// Blocking a user, a revalidation eviction or a role change ends their
// sessions (sessionInvalidate.ts) and closes these. Capped per user, oldest
// closed first: a client reconnects anyway, so a leak can't pile up.
const MAX_STREAMS_PER_USER = 20;
const streamsByUser = new Map<number, Set<Response>>();

/** End every live stream the user has open. Returns how many were closed. */
export function closeStreamsForUser(userId: number): number {
  const set = streamsByUser.get(userId);
  if (!set) return 0;
  const all = [...set];
  streamsByUser.delete(userId);
  for (const res of all) { try { res.end(); } catch { /* already closed */ } }
  return all.length;
}

function track(userId: number, res: Response): () => void {
  let set = streamsByUser.get(userId);
  if (!set) { set = new Set(); streamsByUser.set(userId, set); }
  set.add(res);
  if (set.size > MAX_STREAMS_PER_USER) {
    const oldest = set.values().next().value as Response;
    set.delete(oldest);
    try { oldest.end(); } catch { /* already closed */ }
  }
  return () => {
    const s = streamsByUser.get(userId);
    if (!s) return;
    s.delete(res);
    if (s.size === 0) streamsByUser.delete(userId);
  };
}

// `userId` (the cookie route only) also subscribes the stream to that
// character's own events, e.g. settings changed on another tab or character.
export function streamMapEvents(req: Request, res: Response, mapId: string, userId?: number): void {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // An nginx in front of ours (self-hosted setups) would otherwise buffer
    // the stream and hold updates back until a refresh.
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  res.write(': connected\n\n');

  const unsubscribe = subscribeMap(mapId, res);
  const unsubscribeUser = userId != null ? subscribeUser(userId, res) : () => {};
  // A key client acts as its bound character, so it is that user's stream.
  const holder = userId ?? req.apiAuth?.userId;
  const untrack = holder != null ? track(holder, res) : () => {};
  // Heartbeat keeps intermediaries from closing an idle stream.
  const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 25_000);

  // Hand the new subscriber the current presence roster so it sees who's
  // already here without waiting for the next heartbeat round.
  try {
    res.write(`data: ${JSON.stringify({ type: 'presence.snapshot', viewers: presenceSnapshot(mapId) })}\n\n`);
  } catch { /* closed */ }

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
    unsubscribeUser();
    untrack();
    // Closing the stream = left the map → drop this viewer's presence (TTL is
    // the backstop for unclean disconnects / multiple tabs). No-op for headless
    // key clients, which never had a session character.
    if (req.session.characterId) removePresence(mapId, req.session.characterId);
  });
}
