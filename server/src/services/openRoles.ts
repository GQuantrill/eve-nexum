// OPEN_LOGIN_ROLE=full on an open install (no CORP_ID / ALLIANCE_ID): admins
// made before it was set (every login used to be one) are lowered to 'full',
// all but ADMIN_CHAR_ID. Logins set the same role (routes/auth.ts); this
// catches accounts that don't log in again.
//
// Two statements whatever the count (the public site had ~2,400 admins):
// one for the accounts and one that brings their live sessions into line,
// so the change applies at once and nobody is logged out. Deleting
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
  // Separate from the accounts above, and run on every start: any live
  // session still saying admin for an account that no longer is one takes the
  // account's role. So a failure here is put right at the next start, rather
  // than leaving admin in a session for its 7-day life.
  try {
    await db.query(
      `UPDATE sessions s
          SET sess = jsonb_set(s.sess::jsonb, '{role}', to_jsonb(u.role))::json
         FROM users u
        WHERE u.id::text = s.sess->>'userId'
          AND s.sess->>'role' IN ('admin', 'alliance_admin')
          AND u.role NOT IN ('admin', 'alliance_admin')`,
    );
  } catch (err) {
    // No sessions table yet (it is made on the first request): nothing to fix.
    if ((err as { code?: string }).code !== '42P01') throw err;
  }
  if (rows.length) console.log(`[open-roles] lowered ${rows.length} admin(s) to '${role}' (OPEN_LOGIN_ROLE)`);
  return rows.length;
}
