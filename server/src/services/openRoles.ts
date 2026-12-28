// OPEN_LOGIN_ROLE=full on an open install (no CORP_ID / ALLIANCE_ID): admins
// made before it was set (every login used to be one) are lowered to 'full',
// all but ADMIN_CHAR_ID, and their sessions dropped so it applies at once.
// Logins set the same role (routes/auth.ts); this catches accounts that don't
// log in again.
import { db } from '../db.js';
import { config } from '../config.js';
import { invalidateSessionsForUser } from '../utils/sessionInvalidate.js';

export async function applyOpenLoginRole(): Promise<number> {
  if (config.restrictedMode || config.openLoginRole === 'admin') return 0;
  const { rows } = await db.query<{ id: number }>(
    `UPDATE users SET role = $1, updated_at = NOW()
      WHERE role IN ('admin', 'alliance_admin')
        AND ($2::int IS NULL OR character_id <> $2::int)
      RETURNING id`,
    [config.openLoginRole, config.adminCharId ?? null],
  );
  for (const r of rows) await invalidateSessionsForUser(r.id);
  if (rows.length) console.log(`[open-roles] lowered ${rows.length} admin(s) to '${config.openLoginRole}' (OPEN_LOGIN_ROLE)`);
  return rows.length;
}
