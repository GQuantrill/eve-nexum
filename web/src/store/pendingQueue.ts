import { api } from '../api/client';

interface PendingOp {
  id: string;
  label: string;
  url: string;
  method: string;
  body: string;
  attempts: number;
}

const MAX_ATTEMPTS = 5;
const queue: PendingOp[] = [];
let flushing = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function opId() {
  return Math.random().toString(36).slice(2, 9);
}

// Retry the queue on our own shortly after a write is enqueued, rather than only
// when the 5s location poll happens to flush it — and never at all when nothing
// polls (the jump simulator, or a stationary/logged-out session). The short
// delay lets an in-flight dependency land first: the common case is a connection
// POST that 409'd because its endpoint system's POST hadn't committed yet, so a
// ~0.6s retry succeeds instead of the link sitting broken until the next poll.
function scheduleFlush(delayMs = 600): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => { flushTimer = null; void flushQueue(); }, delayMs);
}

/**
 * Did the server refuse this write on its own terms, rather than fail to receive
 * it? A 4xx is a decision — the same request will be refused again, so queueing
 * it just burns retries and, worse, leaves the optimistic local object standing
 * as though it had been accepted.
 *
 * 401 is excluded deliberately: the session expired, and the write should still
 * be waiting when the user logs back in. 408 and 429 are timing, not judgement.
 * Anything without a status (network down, request aborted) is exactly what the
 * queue is for.
 */
export function isPermanentRejection(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status !== 'number') return false;
  if (status === 401 || status === 408 || status === 429) return false;
  return status >= 400 && status < 500;
}

/**
 * A failure that says nothing about the write itself: the server couldn't be
 * reached or couldn't answer (network down, a deploy restarting it -- 502/503
 * from the proxy for half a minute or more -- or a session to log back into).
 * These never use up an op's attempts: giving up after ~17s dropped edits made
 * during a deploy while they still showed on screen, and the next reload
 * revealed they'd never been saved.
 */
function isTransient(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status !== 'number') return true;
  return status >= 500 || status === 401 || status === 408 || status === 429;
}

export function enqueue(label: string, url: string, method: string, body: string) {
  queue.push({ id: opId(), label, url, method, body, attempts: 0 });
  console.warn(`[queue] Enqueued (${queue.length} pending): ${label}`);
  scheduleFlush();
}

export async function flushQueue(): Promise<void> {
  if (flushing || queue.length === 0) return;
  flushing = true;

  const snapshot = [...queue];
  queue.length = 0;
  let transientPass = false;

  for (const op of snapshot) {
    try {
      await api(op.url, { method: op.method, body: op.body });
      console.log(`[queue] Flushed: ${op.label}`);
    } catch (err) {
      if (isTransient(err)) {
        queue.push(op);
        transientPass = true;
        continue;
      }
      op.attempts += 1;
      if (op.attempts < MAX_ATTEMPTS) {
        queue.push(op);
        console.warn(`[queue] Re-queued (attempt ${op.attempts}/${MAX_ATTEMPTS}): ${op.label}`);
      } else {
        console.error(`[queue] Dropped after ${MAX_ATTEMPTS} attempts: ${op.label}`);
      }
    }
  }

  flushing = false;

  // Anything still queued after a failed pass: retry with a backoff that grows
  // with the worst attempt count, so a dependency that's slow to appear gets
  // time to land without the queue spinning.
  if (queue.length > 0) {
    const worst = Math.max(...queue.map((op) => op.attempts));
    scheduleFlush(transientPass ? 3000 : Math.min(8000, 600 * 2 ** worst));
  }
  notify();
}

// ── Waiting for the queue ─────────────────────────────────────────────────────

const listeners = new Set<() => void>();
function notify(): void { for (const l of listeners) l(); }

/** How many writes are still waiting for the server. */
export function pendingCount(): number {
  return queue.length + (flushing ? 1 : 0);
}

/** Resolves once every queued write has reached the server (or been refused). */
export function whenQueueEmpty(): Promise<void> {
  if (pendingCount() === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => {
      if (pendingCount() > 0) return;
      listeners.delete(check);
      resolve();
    };
    listeners.add(check);
    void flushQueue();
  });
}

// Leaving the page (reload, close) while edits are still waiting would lose
// them: let the browser ask first.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (pendingCount() > 0) e.preventDefault();
  });
}

export function getQueue(): PendingOp[] {
  return [...queue];
}

export function clearQueue(): void {
  queue.length = 0;
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  notify();
}
