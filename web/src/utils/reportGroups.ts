// Reports > Users, shown by corporation or alliance: the listed users folded
// into one row per corp (or alliance), with how many users each has and their
// activity added up. Built in the browser from the users list, so the report's
// filter and time window apply to it the same way.

export type GroupBy = 'corp' | 'alliance';

/** The fields of a users-report row that grouping reads. */
export interface GroupableUser {
  corpId: number | null;
  corpTicker: string | null;
  corpName: string | null;
  allianceId: number | null;
  allianceTicker: string | null;
  allianceName: string | null;
  lastActive: string | null;
  systemsAdded: number;
  systemsDeleted: number;
  sigTypeCounts: Record<string, number>;
  activeInWindow: boolean;
}

export interface GroupRow {
  id: number;
  ticker: string | null;
  name: string | null;
  /** A corp's alliance (as its users last showed it); null for alliance rows. */
  allianceId: number | null;
  allianceTicker: string | null;
  allianceName: string | null;
  /** Corps in an alliance row (0 for corp rows). */
  corps: number;
  users: number;
  /** Users active in the report's window. */
  active: number;
  /** The latest of its users' last activity, ISO, or null. */
  lastActive: string | null;
  systemsAdded: number;
  systemsDeleted: number;
  sigs: number;
}

const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);

/**
 * One row per corp or alliance, most users first (then name). Users with no
 * corp (or no alliance) aren't in any row: `without` counts them.
 */
export function groupUsers(users: GroupableUser[], by: GroupBy): { rows: GroupRow[]; without: number } {
  const out = new Map<number, GroupRow & { corpIds: Set<number> }>();
  let without = 0;
  for (const u of users) {
    const id = by === 'corp' ? u.corpId : u.allianceId;
    if (id == null) { without++; continue; }
    let g = out.get(id);
    if (!g) {
      g = {
        id,
        ticker: by === 'corp' ? u.corpTicker : u.allianceTicker,
        name: by === 'corp' ? u.corpName : u.allianceName,
        allianceId: by === 'corp' ? u.allianceId : null,
        allianceTicker: by === 'corp' ? u.allianceTicker : null,
        allianceName: by === 'corp' ? u.allianceName : null,
        corps: 0, users: 0, active: 0, lastActive: null,
        systemsAdded: 0, systemsDeleted: 0, sigs: 0,
        corpIds: new Set(),
      };
      out.set(id, g);
    }
    // A later user may know the ticker or name an earlier one lacked.
    g.ticker ??= by === 'corp' ? u.corpTicker : u.allianceTicker;
    g.name ??= by === 'corp' ? u.corpName : u.allianceName;
    if (by === 'corp' && g.allianceId == null && u.allianceId != null) {
      g.allianceId = u.allianceId; g.allianceTicker = u.allianceTicker; g.allianceName = u.allianceName;
    }
    if (u.corpId != null) g.corpIds.add(u.corpId);
    g.users++;
    if (u.activeInWindow) g.active++;
    if (u.lastActive && (!g.lastActive || u.lastActive > g.lastActive)) g.lastActive = u.lastActive;
    g.systemsAdded += u.systemsAdded;
    g.systemsDeleted += u.systemsDeleted;
    g.sigs += sum(u.sigTypeCounts);
  }
  const rows = [...out.values()].map(({ corpIds, ...g }) => ({ ...g, corps: by === 'alliance' ? corpIds.size : 0 }));
  rows.sort((a, b) => b.users - a.users || (a.name ?? '').localeCompare(b.name ?? ''));
  return { rows, without };
}
