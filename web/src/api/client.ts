import i18n from 'i18next';
import { CLIENT_ID } from './clientId';
import { isDesktop } from '../desktop/bridge';
import { noteServerDate } from '../utils/serverClock';

const BASE = import.meta.env.VITE_API_URL ?? '';

// Module-level share-token holder. Set by ShareModeContext on mount and
// cleared when the share view unmounts. The API client appends it to every
// outgoing GET so the server's optionalAuth middleware can authorise the
// request, and refuses to send writes — share viewers are strictly read-only.
let shareToken: string | null = null;

export function setShareToken(token: string | null): void {
  shareToken = token;
}

// When true, write requests (POST/PATCH/PUT/DELETE) are short-circuited to a
// resolved no-op instead of hitting the network. Used by nexumDebug's
// simulateJumps({ dryRun: true }) so the placement code can be exercised
// (e.g. logged out) without firing — or queuing — doomed map writes. The
// promise RESOLVES (not rejects), so callers' .catch(enqueue) never runs.
let writesSuppressed = false;

export function setWritesSuppressed(suppressed: boolean): void {
  writesSuppressed = suppressed;
}

const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

// Global 401 handler. A 401 means the session is gone (server-side revocation,
// idle expiry, an admin removing access, ...). AuthContext registers a handler
// that clears the user and drops back to the login screen so the app doesn't sit
// there firing doomed requests. Registered once; null in share/logged-out mode.
let unauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

// Thrown on a non-2xx response. `.message` stays the terse "API <path> → <status>"
// form for backward compatibility (existing callers show it), while `.status`,
// `.code` (the server's `error` field) and `.serverMessage` (its `message` field)
// let callers surface a specific, human-readable reason instead of a generic one.
/** On the /auth/me check only: whether this is the desktop app and which
 *  language is in use, for the server's anonymous usage counts. */
function usageHeaders(path: string): Record<string, string> {
  if (!path.startsWith('/auth/me')) return {};
  const h: Record<string, string> = { 'X-Nexum-Lang': (i18n.language || 'en').slice(0, 2) };
  if (isDesktop()) h['X-Nexum-Desktop'] = '1';
  return h;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly serverMessage?: string;
  readonly body?: unknown;
  constructor(path: string, status: number, body: unknown) {
    super(`API ${path} → ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    if (body && typeof body === 'object') {
      const b = body as { error?: unknown; message?: unknown };
      if (typeof b.error === 'string')   this.code = b.error;
      if (typeof b.message === 'string') this.serverMessage = b.message;
    }
  }
}

/**
 * `timeoutMs` aborts a request that hasn't finished in time. Opt-in, because a
 * blanket timeout would cut off the genuinely slow endpoints (route solving,
 * standings refreshes).
 *
 * It matters most to the polls. A `fetch` has no timeout of its own, so a
 * request can stay pending forever when the socket dies without an error --
 * a laptop suspending, wifi dropping, a proxy holding the connection open. A
 * poll that de-dupes on an in-flight promise then has nothing to resolve it,
 * and stops polling for the life of the page.
 */
export type ApiOptions = RequestInit & { timeoutMs?: number };

export async function api<T = unknown>(path: string, options?: ApiOptions): Promise<T> {
  const method = (options?.method ?? 'GET').toUpperCase();

  // Dry-run: swallow writes before any network work so they neither send nor
  // enqueue. Resolves undefined, matching a 204/empty response.
  if (writesSuppressed && WRITE_METHODS.has(method)) {
    return undefined as T;
  }

  // In share mode: block writes outright (no edits without an account) and
  // send the token with every read so the server can authorise it. As a
  // header, not in the query string: a URL lands in proxy and access logs,
  // and the token opens the map to anyone who reads them.
  if (shareToken && WRITE_METHODS.has(method)) {
    throw new Error(`Cannot ${method} ${path} in share mode`);
  }
  const shareHeader: Record<string, string> = shareToken ? { 'X-Share-Token': shareToken } : {};

  const { headers: optHeaders, timeoutMs, ...rest } = options ?? {};

  // Only fit an abort when asked for one and the caller isn't managing its own
  // signal. Cleared in the finally below so a completed request doesn't leave a
  // timer running.
  const controller = timeoutMs != null && rest.signal == null ? new AbortController() : null;
  const abortTimer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let res: Response;
  const sentAt = Date.now();
  try {
    res = await fetch(`${BASE}${path}`, {
      credentials: 'include',
      ...rest,
      ...(controller ? { signal: controller.signal } : {}),
      // Merge last so Content-Type / client id survive even when a caller passes
      // its own headers (previously `...options` could replace them wholesale).
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID, ...usageHeaders(path), ...shareHeader, ...optHeaders },
    });
  } finally {
    if (abortTimer) clearTimeout(abortTimer);
  }
  // Test doubles may answer without headers.
  noteServerDate(res.headers?.get('date') ?? null, sentAt, Date.now());
  if (!res.ok) {
    // Read the error body (JSON { error, message }) so callers can show the
    // real reason. Tolerant of non-JSON / empty error bodies.
    let body: unknown;
    try { body = await res.json(); } catch { /* no or non-JSON body */ }
    // 401 = no valid session. Notify the app (it clears auth + shows login).
    // The handler itself guards the "were we even logged in?" case, so an
    // unauthenticated /auth/me probe doesn't trigger a spurious redirect.
    if (res.status === 401) unauthorizedHandler?.();
    throw new ApiError(path, res.status, body);
  }
  // A 204 (or otherwise empty) response has no body to parse — calling
  // res.json() on it throws "Unexpected end of JSON input". Treat no-content
  // responses as a successful undefined so callers that don't read the body
  // (DELETEs, etc.) don't surface a bogus error.
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as T;
  }
  return res.json() as Promise<T>;
}

export const apiUrl = (path: string) => `${BASE}${path}`;
