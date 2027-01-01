export type UnlockWindow = { startDate: string; endDate: string; expiresAt: number };

export type UnlockRequest = {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  adminNote: string;
  expiresAt: string | null;
};

const DAY = 86400000;

export function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);
}

export function dateDiff(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY);
}

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 10) return false;
  const [y, m, d] = value.split('-');
  if (!y || !m || !d || y.length !== 4 || m.length !== 2 || d.length !== 2) return false;
  if (![...y, ...m, ...d].every((c) => c >= '0' && c <= '9')) return false;
  const t = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}

export type DayLockStatus = {
  date: string;
  status: 'open' | 'locked' | 'temporarily_open' | 'unlocked_by_settings' | 'admin';
  locked: boolean;
  lastOpenDate: string | null;
  closesAt: string | null;
  daysRemaining: number | null;
  unlockedUntil: string | null;
};

/**
 * A day stays editable through date + lockDays (Bogota) and closes at the next midnight.
 * daysRemaining counts calendar days until the closing day, so the last editable day returns 0.
 */
export function dayLockStatus(
  date: string,
  today: string,
  lockDays: number,
  isAdmin: boolean,
  unlocks: UnlockWindow[],
  now = Date.now()
): DayLockStatus {
  if (!lockDays) {
    return { date, status: 'unlocked_by_settings', locked: false, lastOpenDate: null, closesAt: null, daysRemaining: null, unlockedUntil: null };
  }
  const lastOpenDate = shiftDate(date, lockDays);
  const closesAt = shiftDate(lastOpenDate, 1) + 'T00:00:00-05:00';
  const remaining = lockDays - dateDiff(date, today);
  if (remaining >= 0) {
    return { date, status: isAdmin ? 'admin' : 'open', locked: false, lastOpenDate, closesAt, daysRemaining: remaining, unlockedUntil: null };
  }
  const active = unlocks
    .filter((u) => u.expiresAt > now && u.startDate <= date && u.endDate >= date)
    .reduce<number | null>((max, u) => (max === null || u.expiresAt > max ? u.expiresAt : max), null);
  if (active !== null) {
    return { date, status: 'temporarily_open', locked: false, lastOpenDate, closesAt, daysRemaining: 0, unlockedUntil: new Date(active).toISOString() };
  }
  return {
    date,
    status: isAdmin ? 'admin' : 'locked',
    locked: !isAdmin,
    lastOpenDate,
    closesAt,
    daysRemaining: 0,
    unlockedUntil: null,
  };
}

export function periodOverview(today: string, lockDays: number) {
  if (!lockDays) {
    return { today, lockDays, enabled: false, firstOpenDate: null, lastLockedDate: null, nextClosingDate: null, lastDayToRegister: null, daysRemaining: null };
  }
  const firstOpenDate = shiftDate(today, -lockDays);
  return {
    today,
    lockDays,
    enabled: true,
    firstOpenDate,
    lastLockedDate: shiftDate(firstOpenDate, -1),
    nextClosingDate: firstOpenDate,
    lastDayToRegister: today,
    // The oldest editable day always closes at the end of today.
    daysRemaining: 0,
  };
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export function formatDay(date: string): string {
  const [y, m, d] = date.split('-');
  const label = String(Number(d)) + ' ' + MONTHS[Number(m) - 1];
  const currentYear = new Date(Date.now() - 5 * 3600000).getUTCFullYear();
  return Number(y) === currentYear ? label : label + ' ' + y;
}

export function formatRange(start: string, end: string): string {
  return start === end ? formatDay(start) : formatDay(start) + ' – ' + formatDay(end);
}

export function formatExpiry(value: string | number): string {
  return new Date(value).toLocaleString('es-CO', {
    timeZone: 'America/Bogota',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}
