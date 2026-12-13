import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { verifyEveAccessToken, resetEveJwks } from './eveJwt.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'JWT-Signature-Key', alg: 'RS256', use: 'sig' };
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const good = { iss: 'https://login.eveonline.com', aud: ['client-1', 'EVE Online'], sub: 'CHARACTER:EVE:90000001', name: 'Pilot', exp: now + 1200 };

function token(claims: object = good, key = privateKey, kid = 'JWT-Signature-Key') {
  const h = b64({ alg: 'RS256', kid, typ: 'JWT' }), p = b64(claims);
  return `${h}.${p}.${sign('sha256', Buffer.from(`${h}.${p}`), key).toString('base64url')}`;
}

beforeEach(() => {
  resetEveJwks();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());

describe('verifyEveAccessToken', () => {
  it('accepts a token CCP signed for this client', async () => {
    expect((await verifyEveAccessToken(token(), 'client-1')).sub).toBe('CHARACTER:EVE:90000001');
  });

  it('refuses a forged or altered token', async () => {
    await expect(verifyEveAccessToken(token(good, other.privateKey), 'client-1')).rejects.toThrow('bad signature');
    const [h, , s] = token().split('.');
    await expect(verifyEveAccessToken(`${h}.${b64({ ...good, sub: 'CHARACTER:EVE:1' })}.${s}`, 'client-1')).rejects.toThrow('bad signature');
    await expect(verifyEveAccessToken(token(good, privateKey, 'nope'), 'client-1')).rejects.toThrow('unknown signing key');
    await expect(verifyEveAccessToken('a.b', 'client-1')).rejects.toThrow('malformed');
  });

  it('refuses another app\'s, an expired or a wrongly issued token', async () => {
    await expect(verifyEveAccessToken(token(), 'client-2')).rejects.toThrow('wrong audience');
    await expect(verifyEveAccessToken(token({ ...good, exp: now - 600 }), 'client-1')).rejects.toThrow('expired');
    await expect(verifyEveAccessToken(token({ ...good, iss: 'evil.example' }), 'client-1')).rejects.toThrow('wrong issuer');
  });
});
