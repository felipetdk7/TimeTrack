import type { D1Database } from '@cloudflare/workers-types';
import type { UnlockRequest, UnlockWindow } from '../../src/data/periods';
import { dayLockStatus, periodOverview } from '../../src/data/periods';
import { bogotaDateString } from './bogota';
import { isEntryLocked, loadLockDays } from './entries-logic';

export async function loadActiveUnlocks(db: D1Database, userId: string): Promise<UnlockWindow[]> {
  const rows = await db
    .prepare(
      "SELECT start_date, end_date, expires_at FROM period_unlock_requests WHERE user_id = ? AND status = 'approved' AND expires_at > ? ORDER BY start_date"
    )
    .bind(userId, Date.now())
    .all<{ start_date: string; end_date: string; expires_at: number }>();
  return (rows.results || []).map((r) => ({
    startDate: r.start_date,
    endDate: r.end_date,
    expiresAt: Number(r.expires_at),
  }));
}

export async function loadUserLock(db: D1Database, userId: string, isAdmin: boolean) {
  const lockDays = await loadLockDays(db);
  const unlocks = isAdmin || !lockDays ? [] : await loadActiveUnlocks(db, userId);
  return {
    lockDays,
    unlocks,
    isLocked(date: string): boolean {
      if (!isEntryLocked(date, lockDays, isAdmin)) return false;
      const now = Date.now();
      return !unlocks.some((u) => u.expiresAt > now && u.startDate <= date && u.endDate >= date);
    },
  };
}

export async function mcpPeriodStatus(
  db: D1Database,
  user: { id: string; role: 'admin' | 'employee' },
  dates: string[]
) {
  const lockDays = await loadLockDays(db);
  const isAdmin = user.role === 'admin';
  const unlocks = await loadActiveUnlocks(db, user.id);
  const today = bogotaDateString(0);
  const now = Date.now();
  const overview = periodOverview(today, lockDays);
  return {
    timezone: 'America/Bogota',
    today,
    lockDays: lockDays,
    admin_exempt: isAdmin,
    first_open_date: overview.firstOpenDate,
    locked_through: overview.lastLockedDate,
    temporary_unlocks: unlocks.map((u) => ({
      start_date: u.startDate,
      end_date: u.endDate,
      expires_at: new Date(u.expiresAt).toISOString(),
    })),
    days: [...new Set(dates)].sort().map((date) => {
      const d = dayLockStatus(date, today, lockDays, isAdmin, unlocks, now);
      return {
        date,
        status: d.status,
        locked: d.locked,
        days_remaining: d.daysRemaining,
        last_open_date: d.lastOpenDate,
        closes_at: d.closesAt,
        unlocked_until: d.unlockedUntil,
      };
    }),
  };
}

type Row = {
  id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  start_date: string;
  end_date: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  decided_by_name: string | null;
  decided_at: string | null;
  admin_note: string;
  expires_at: number | null;
};

export async function listUnlockRequests(db: D1Database, userId?: string): Promise<UnlockRequest[]> {
  const base = `SELECT r.*, u.name AS user_name, u.email AS user_email, a.name AS decided_by_name
    FROM period_unlock_requests r
    JOIN users u ON u.id = r.user_id
    LEFT JOIN users a ON a.id = r.decided_by`;
  const order = " ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.created_at DESC";
  const rows = userId
    ? await db.prepare(base + ' WHERE r.user_id = ?' + order + ' LIMIT 200').bind(userId).all<Row>()
    : await db.prepare(base + order + ' LIMIT 500').all<Row>();
  const now = Date.now();
  return (rows.results || []).map((r) => ({
    id: r.id,
    userId: r.user_id,
    userName: r.user_name,
    userEmail: r.user_email,
    startDate: r.start_date,
    endDate: r.end_date,
    reason: r.reason,
    status:
      r.status === 'approved' && (r.expires_at === null || Number(r.expires_at) <= now)
        ? 'expired'
        : r.status,
    createdAt: r.created_at,
    decidedBy: r.decided_by_name,
    decidedAt: r.decided_at,
    adminNote: r.admin_note,
    expiresAt: r.expires_at === null ? null : new Date(Number(r.expires_at)).toISOString(),
  }));
}
