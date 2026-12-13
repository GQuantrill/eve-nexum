import { createPublicKey, verify, type KeyObject, type JsonWebKey } from 'node:crypto';
import { createLogger } from './logger.js';

const log = createLogger('sso');

// EVE SSO signs its access tokens (JWTs) with keys published here.
const JWKS_URL = 'https://login.eveonline.com/oauth/jwks';
const ISSUERS = new Set(['login.eveonline.com', 'https://login.eveonline.com']);
const KEYS_TTL_MS = 24 * 60 * 60 * 1000;
// A token naming a key we don't have refetches the set, at most this often.
const REFETCH_MIN_MS = 60 * 1000;
const CLOCK_SKEW_S = 60;

export interface EveTokenClaims {
  sub: string;
  name: string;
  scp?: string | string[];
  exp: number;
  [k: string]: unknown;
}

export class EveTokenError extends Error {
  constructor(message: string) { super(message); this.name = 'EveTokenError'; }
}

let keys: { at: number; byKid: Map<string, { key: KeyObject; alg: string }> } | null = null;
let lastFetch = 0;

async function loadKeys(): Promise<NonNullable<typeof keys>> {
  lastFetch = Date.now();
  const r = await fetch(JWKS_URL, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new EveTokenError(`JWKS fetch failed: ${r.status}`);
  const body = await r.json() as { keys?: Array<JsonWebKey & { kid?: string; alg?: string }> };
  const byKid = new Map<string, { key: KeyObject; alg: string }>();
  for (const k of body.keys ?? []) {
    if (!k.kid || (k.alg !== 'RS256' && k.alg !== 'ES256')) continue;
    try { byKid.set(k.kid, { key: createPublicKey({ key: k, format: 'jwk' }), alg: k.alg }); }
    catch (err) { log.warn(`unusable SSO key ${k.kid}:`, err); }
  }
  keys = { at: Date.now(), byKid };
  return keys;
}

async function keyFor(kid: string) {
  let set = keys && Date.now() - keys.at < KEYS_TTL_MS ? keys : await loadKeys();
  let k = set.byKid.get(kid);
  if (!k && Date.now() - lastFetch >= REFETCH_MIN_MS) {
    set = await loadKeys();
    k = set.byKid.get(kid);
  }
  return k;
}

const part = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Record<string, unknown>;

/**
 * Check an access token from the SSO code exchange before trusting who it
 * names: CCP's signature, issuer, audience (our client id) and expiry. The
 * token arrives straight from CCP over TLS, so this is defence in depth --
 * it keeps the login decision on what CCP signed rather than on whatever the
 * token endpoint's response happened to contain.
 */
export async function verifyEveAccessToken(token: string, clientId: string, nowMs = Date.now()): Promise<EveTokenClaims> {
  const segs = typeof token === 'string' ? token.split('.') : [];
  if (segs.length !== 3) throw new EveTokenError('malformed token');
  let header: Record<string, unknown>, claims: Record<string, unknown>;
  try { header = part(segs[0]); claims = part(segs[1]); } catch { throw new EveTokenError('malformed token'); }

  const kid = typeof header.kid === 'string' ? header.kid : '';
  const k = kid ? await keyFor(kid) : undefined;
  if (!k || header.alg !== k.alg) throw new EveTokenError('unknown signing key');
  const ok = verify(
    'sha256',
    Buffer.from(`${segs[0]}.${segs[1]}`),
    k.alg === 'ES256' ? { key: k.key, dsaEncoding: 'ieee-p1363' } : k.key,
    Buffer.from(segs[2], 'base64url'),
  );
  if (!ok) throw new EveTokenError('bad signature');

  if (!ISSUERS.has(String(claims.iss))) throw new EveTokenError('wrong issuer');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(clientId)) throw new EveTokenError('wrong audience');
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_S < nowMs / 1000) throw new EveTokenError('expired');
  if (typeof claims.sub !== 'string' || !/^CHARACTER:EVE:\d+$/.test(claims.sub)) throw new EveTokenError('bad subject');
  if (typeof claims.name !== 'string') throw new EveTokenError('no character name');
  return claims as EveTokenClaims;
}

/** Test hook: forget the cached signing keys. */
export function resetEveJwks(): void { keys = null; lastFetch = 0; }
