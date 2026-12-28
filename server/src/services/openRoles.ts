// OPEN_LOGIN_ROLE=full on an open install (no CORP_ID / ALLIANCE_ID): admins
// made before it was set (every login used to be one) are lowered to 'full',
// all but ADMIN_CHAR_ID. Logins set the same role (routes/auth.ts); this
// catches accounts that don't log in again.
//
// Two statements whatever the count (the public site had ~2,400 admins):
// one for the accounts and one that sets the same role inside their live
// sessions, so the change applies at once and nobody is logged out. Deleting
// sessions one account at a time read the whole sessions table per account,
// before the server started listening.
import { db } from '../db.js';
import { config } from '../config.js';

export async function applyOpenLoginRole(): Promise<number> {
  if (config.restrictedMode || config.openLoginRole === 'admin') return 0;
  const role = config.openLoginRole;
  const { rows } = await db.query<{ id: number }>(
    `UPDATE users SET role = $1, updated_at = NOW()
      WHERE role IN ('admin', 'alliance_admin')
        AND ($2::int IS NULL OR character_id <> $2::int)
      RETURNING id`,
    [role, config.adminCharId ?? null],
  );
  if (!rows.length) return 0;
  try {
    await db.query(
      `UPDATE sessions SET sess = jsonb_set(sess::jsonb, '{role}', to_jsonb($1::text))::json
        WHERE sess->>'userId' = ANY($2::text[])`,
      [role, rows.map((r) => String(r.id))],
    );
  } catch (err) {
    // No sessions table yet (made on first request): nothing to update.
    console.warn('[open-roles] could not update live sessions:', (err as Error).message);
  }
  console.log(`[open-roles] lowered ${rows.length} admin(s) to '${role}' (OPEN_LOGIN_ROLE)`);
  return rows.length;
}
