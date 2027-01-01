import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';
import { mapEntry, mapProject, mapTask, mapUser } from '../lib/mappers';
import { getSettings } from '../lib/settings';

export const bootstrapRoutes = new Hono<{
  Bindings: Env;
  Variables: AppVars;
}>();

bootstrapRoutes.get('/bootstrap', requireAuth, async (c) => {
  const userId = c.get('userId');
  const role = c.get('userRole');

  const settings = await getSettings(c.env.DB);

  const usersResult = await c.env.DB.prepare(
    'SELECT id, email, name, avatar_url, role FROM users WHERE active = 1 ORDER BY name'
  ).all<{
    id: string;
    email: string;
    name: string;
    avatar_url: string | null;
    role: 'admin' | 'employee';
  }>();

  const projectsResult = await c.env.DB.prepare(
    `SELECT p.id, p.name, p.color, p.active, c.name as client_name
     FROM projects p
     JOIN clients c ON c.id = p.client_id
     WHERE p.active = 1
     ORDER BY p.name`
  ).all<{
    id: string;
    name: string;
    color: string;
    active: number;
    client_name: string;
  }>();

  const tasksResult = await c.env.DB.prepare(
    `SELECT t.id, t.project_id, t.name, t.status, t.assignee_id, t.estimated_hours, t.unestimated,
       (? = 1 OR t.assignee_id = ? OR (
         (t.assignee_id IS NULL OR t.assignee_id = '') AND (
           t.created_by = ? OR EXISTS (
             SELECT 1 FROM time_entries te WHERE te.task_id = t.id AND te.user_id = ?
           )
         )
       )) AS can_change_status
     FROM tasks t WHERE t.active = 1`
  )
    .bind(role === 'admin' ? 1 : 0, userId, userId, userId)
    .all<Parameters<typeof mapTask>[0]>();

  const orderResult = await c.env.DB.prepare(
    'SELECT o.task_id, o.position FROM user_task_order o JOIN tasks t ON t.id = o.task_id ' +
    'WHERE o.user_id = ?1 AND t.active = 1 AND (?2 = 1 OR t.assignee_id = ?1 OR EXISTS ( ' +
    'SELECT 1 FROM time_entries te WHERE te.task_id = t.id AND te.user_id = ?1))'
  )
    .bind(userId, role === 'admin' ? 1 : 0)
    .all<{ task_id: string; position: number }>();
  const taskOrder: Record<string, number> = {};
  for (const row of orderResult.results || []) {
    taskOrder[row.task_id] = row.position;
  }

  const entriesSql =
    role === 'admin'
      ? `SELECT * FROM time_entries WHERE is_running = 0 ORDER BY started_at DESC LIMIT 5000`
      : `SELECT * FROM time_entries WHERE user_id = ? AND is_running = 0 ORDER BY started_at DESC LIMIT 2000`;

  const entriesResult =
    role === 'admin'
      ? await c.env.DB.prepare(entriesSql).all()
      : await c.env.DB.prepare(entriesSql).bind(userId).all();

  const running = await c.env.DB.prepare(
    `SELECT * FROM time_entries WHERE user_id = ? AND is_running = 1 LIMIT 1`
  )
    .bind(userId)
    .first();

  const me = (usersResult.results || []).find(
    (u: { id: string }) => u.id === userId
  );

  let timer = { taskId: null as string | null, startTime: null as string | null };
  if (running) {
    timer = {
      taskId: running.task_id as string,
      startTime: running.started_at as string,
    };
  }

  const calendarSync = await c.env.DB.prepare(
    'SELECT last_synced_at FROM calendar_sync_state WHERE user_id = ?'
  )
    .bind(userId)
    .first<{ last_synced_at: string }>();

  return c.json({
    lastCalendarSync: calendarSync?.last_synced_at ?? null,
    settings: {
      lockDays: settings.lockDays,
      companyDomain: settings.companyDomain,
      weeklyGoalHours: settings.weeklyGoalHours,
    },
    user: me ? mapUser(me) : null,
    users: (usersResult.results || []).map(mapUser),
    projects: (projectsResult.results || []).map(mapProject),
    tasks: (tasksResult.results || []).map(mapTask),
    taskOrder,
    entries: (entriesResult.results || []).map((r: Record<string, unknown>) =>
      mapEntry(r as Parameters<typeof mapEntry>[0])
    ),
    timer,
  });
});
