import { describe, it, expect } from 'vitest';
import { canEditMapBookmark } from './access';

// Mirrors the server's PATCH /maps rule for the shared map settings.
describe('canEditMapBookmark', () => {
  const corp = { isCorpMap: true }, alliance = { isAllianceMap: true }, personal = {};
  it('corp map: Full and admins, not other members even though they count as owners', () => {
    expect(canEditMapBookmark(corp, 'full', true)).toBe(true);
    expect(canEditMapBookmark(corp, 'admin', true)).toBe(true);
    for (const r of ['edit', 'contributor', 'readonly'] as const) expect(canEditMapBookmark(corp, r, true)).toBe(false);
  });
  it('alliance map: Full and alliance admins', () => {
    expect(canEditMapBookmark(alliance, 'full', true)).toBe(true);
    expect(canEditMapBookmark(alliance, 'alliance_admin', true)).toBe(true);
    expect(canEditMapBookmark(alliance, 'admin', true)).toBe(false);
  });
  it('personal map: the owner only', () => {
    expect(canEditMapBookmark(personal, 'readonly', true)).toBe(true);
    expect(canEditMapBookmark(personal, 'full', false)).toBe(false);
  });
});
