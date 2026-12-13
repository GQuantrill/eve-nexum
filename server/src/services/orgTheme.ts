import { db } from '../db.js';
import type { OrgScope } from './flagPresets.js';

// The org's colour theme: an admin sets one and everyone in the corp or
// alliance who hasn't picked a theme of their own gets it, so an install can
// wear its corp's or alliance's colours. Members can still pick any other
// theme, and the org's stays in their picker to go back to.
//
// The same four seed colours a pilot's own theme is made of (web
// utils/themes.ts); the client works out every other colour from them.

export interface OrgThemeSeeds { primary: string; highlight: string; bg: string; accent: string }
export interface OrgTheme {
  name: string;
  seeds: OrgThemeSeeds;
  updatedAt: string | null;
  updatedByName: string | null;
}

export const ORG_THEME_NAME_MAX = 30;
const SEED_KEYS = ['primary', 'highlight', 'bg', 'accent'] as const;
const HEX = /^#[0-9a-f]{6}$/i;

/** A theme from a request body, or null when it isn't one: a name (trimmed,
 *  at most 30 characters, may be blank) and four #rrggbb colours. Nothing
 *  else is kept. */
export function parseOrgTheme(body: unknown): { name: string; seeds: OrgThemeSeeds } | null {
  if (!body || typeof body !== 'object') return null;
  const { name, seeds } = body as { name?: unknown; seeds?: unknown };
  if (name !== undefined && typeof name !== 'string') return null;
  if (!seeds || typeof seeds !== 'object') return null;
  const s = seeds as Record<string, unknown>;
  const out = {} as OrgThemeSeeds;
  for (const k of SEED_KEYS) {
    const v = s[k];
    if (typeof v !== 'string' || !HEX.test(v)) return null;
    out[k] = v.toLowerCase();
  }
  return { name: (name ?? '').trim().slice(0, ORG_THEME_NAME_MAX), seeds: out };
}

export async function readOrgTheme(scope: OrgScope | null): Promise<OrgTheme | null> {
  if (!scope) return null;
  const { rows } = await db.query<{ name: string; seeds: unknown; updatedAt: string; updatedByName: string | null }>(
    `SELECT t.name, t.seeds, t.updated_at AS "updatedAt", u.character_name AS "updatedByName"
       FROM org_themes t
       LEFT JOIN users u ON u.id = t.updated_by
      WHERE t.scope_kind = $1 AND t.scope_id = $2`,
    [scope.kind, scope.id],
  );
  const r = rows[0];
  // Re-checked on the way out too, so a hand-edited row can't put anything
  // but four colours into everyone's page.
  const parsed = r ? parseOrgTheme({ name: r.name, seeds: r.seeds }) : null;
  return r && parsed ? { ...parsed, updatedAt: r.updatedAt, updatedByName: r.updatedByName } : null;
}

export async function writeOrgTheme(
  scope: OrgScope, theme: { name: string; seeds: OrgThemeSeeds }, userId: number,
): Promise<void> {
  await db.query(
    `INSERT INTO org_themes (scope_kind, scope_id, name, seeds, updated_by, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, NOW())
     ON CONFLICT (scope_kind, scope_id) DO UPDATE
       SET name = EXCLUDED.name, seeds = EXCLUDED.seeds,
           updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [scope.kind, scope.id, theme.name, JSON.stringify(theme.seeds), userId],
  );
}

export async function clearOrgTheme(scope: OrgScope): Promise<void> {
  await db.query(`DELETE FROM org_themes WHERE scope_kind = $1 AND scope_id = $2`, [scope.kind, scope.id]);
}
