import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';
import { getSettings } from '../lib/settings';
import { getValidAccessToken } from '../lib/google';
import { fetchOutOfOfficeDays } from '../lib/google-timesheet';
import { loadUserLock } from '../lib/unlocks';
import { mapEntry } from '../lib/mappers';
import { bogotaDateString } from '../lib/bogota';
import { isValidDate, shiftDate } from '../../src/data/periods';
import { buildTimesheetDays, mondayOfWeek, type TimesheetData } from '../../src/data/timesheet';

export const timesheetRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

timesheetRoutes.get('/timesheet', requireAuth, async (c) => {
  const requester = c.get('userId');
  const isAdmin = c.get('userRole') === 'admin';
  const userId = c.req.query('userId') || requester;
  if (userId !== requester && !isAdmin) {
    return c.json({ error: 'No autorizado' }, 403);
  }
  const requested = c.req.query('week') || bogotaDateString(0);
  if (!isValidDate(requested)) return c.json({ error: 'Fecha inválida.' }, 400);
  const weekStart = mondayOfWeek(requested);
  const weekEnd = shiftDate(weekStart, 6);

  const settings = await getSettings(c.env.DB);
  const rows = await c.env.DB.prepare(
    'SELECT * FROM time_entries WHERE user_id = ? AND is_running = 0 ' +
      'AND julianday(started_at) >= julianday(?) AND julianday(started_at) < julianday(?) ORDER BY julianday(started_at)'
  )
    .bind(userId, weekStart + 'T00:00:00-05:00', shiftDate(weekStart, 7) + 'T00:00:00-05:00')
    .all<Parameters<typeof mapEntry>[0]>();

  let calendarStatus: TimesheetData['calendarStatus'] = 'ok';
  let outOfOffice: Array<{ date: string; label: string }> = [];
  try {
    const token = await getValidAccessToken(c.env, c.env.DB, userId);
    if (!token) calendarStatus = 'not_connected';
    else outOfOffice = await fetchOutOfOfficeDays(token, weekStart, weekEnd);
  } catch {
    calendarStatus = 'error';
  }

  const lock = await loadUserLock(c.env.DB, requester, isAdmin);
  const { days, adjustedGoalHours } = buildTimesheetDays(
    weekStart,
    settings.weeklyGoalHours,
    outOfOffice,
    (date) => lock.isLocked(date)
  );
  const data: TimesheetData = {
    weekStart,
    weekEnd,
    userId,
    weeklyGoalHours: settings.weeklyGoalHours,
    adjustedGoalHours,
    days,
    entries: (rows.results || []).map(mapEntry),
    calendarStatus,
  };
  return c.json(data);
});

// Total completed time per task across the team, for the board progress bars.
timesheetRoutes.get('/task-hours', requireAuth, async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT task_id, SUM(COALESCE(duration_seconds, 0)) AS seconds FROM time_entries ' +
      'WHERE is_running = 0 GROUP BY task_id'
  ).all<{ task_id: string; seconds: number }>();
  const hours: Record<string, number> = {};
  for (const r of rows.results || []) hours[r.task_id] = Number(r.seconds || 0) / 3600;
  return c.json({ hours });
});
