import type { D1Database } from '@cloudflare/workers-types';
import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';
import { mapEntry } from '../lib/mappers';
import { bogotaDateFromIso } from '../lib/bogota';
import { createSpreadsheetWithRows, getValidAccessToken } from '../lib/google';

export const reportsRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

async function queryEntries(
  db: D1Database,
  userId: string,
  role: 'admin' | 'employee',
  start: string,
  end: string,
  filterUserId?: string
) {
  const rows =
    role === 'admin'
      ? filterUserId && filterUserId !== 'all'
        ? await db
            .prepare(
              `SELECT * FROM time_entries WHERE is_running = 0 AND user_id = ?
               ORDER BY started_at DESC`
            )
            .bind(filterUserId)
            .all()
        : await db
            .prepare(
              `SELECT * FROM time_entries WHERE is_running = 0 ORDER BY started_at DESC`
            )
            .all()
      : await db
          .prepare(
            `SELECT * FROM time_entries WHERE is_running = 0 AND user_id = ? ORDER BY started_at DESC`
          )
          .bind(userId)
          .all();

  const mapped = (rows.results || [])
    .map((r) => mapEntry(r as Parameters<typeof mapEntry>[0]))
    .filter((e) => e.date >= start && e.date <= end);
  return mapped;
}

reportsRoutes.get('/reports/summary', requireAuth, async (c) => {
  const start = c.req.query('start') || '1970-01-01';
  const end = c.req.query('end') || '2099-12-31';
  const filterUser = c.req.query('userId') || 'all';

  const entries = await queryEntries(
    c.env.DB,
    c.get('userId'),
    c.get('userRole'),
    start,
    end,
    filterUser
  );

  const byUser = new Map<string, number>();
  for (const e of entries) {
    byUser.set(e.userId, (byUser.get(e.userId) || 0) + e.durationMinutes);
  }

  return c.json({
    entries,
    totalMinutes: entries.reduce((s, e) => s + e.durationMinutes, 0),
    byUser: Object.fromEntries(byUser),
  });
});

reportsRoutes.get('/reports/export.csv', requireAuth, async (c) => {
  const start = c.req.query('start') || '1970-01-01';
  const end = c.req.query('end') || '2099-12-31';
  const entries = await queryEntries(
    c.env.DB,
    c.get('userId'),
    c.get('userRole'),
    start,
    end,
    c.req.query('userId') || 'all'
  );

  const users = await c.env.DB.prepare(
    'SELECT id, name, email FROM users'
  ).all<{ id: string; name: string; email: string }>();
  type UserRow = { id: string; name: string; email: string };
  type ProjRow = { id: string; name: string; client: string };
  type TaskRow = { id: string; name: string };

  const userMap = new Map<string, UserRow>(
    ((users.results || []) as UserRow[]).map((u) => [u.id, u])
  );

  const projects = await c.env.DB.prepare(
    `SELECT p.id, p.name, c.name as client FROM projects p JOIN clients c ON c.id = p.client_id`
  ).all<ProjRow>();
  const projMap = new Map<string, ProjRow>(
    (projects.results || []).map((p) => [p.id, p])
  );

  const tasks = await c.env.DB.prepare('SELECT id, name FROM tasks').all<TaskRow>();
  const taskMap = new Map<string, TaskRow>(
    (tasks.results || []).map((t) => [t.id, t])
  );

  const header = [
    'Fecha',
    'Colaborador',
    'Cliente',
    'Proyecto',
    'Tarea',
    'Inicio',
    'Fin',
    'Horas',
    'Nota',
    'Fuente',
  ];
  const lines = [header.join(',')];
  for (const e of entries) {
    const u = userMap.get(e.userId);
    const p = projMap.get(e.projectId);
    const t = taskMap.get(e.taskId);
    const hours = (e.durationMinutes / 60).toFixed(2);
    const row = [
      e.date,
      u?.name || e.userId,
      p?.client || '',
      p?.name || '',
      t?.name || '',
      e.startTime,
      e.endTime,
      hours,
      `"${(e.note || '').replace(/"/g, '""')}"`,
      e.source,
    ];
    lines.push(row.join(','));
  }
  const bom = '\uFEFF';
  return new Response(bom + lines.join('\n'), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="timetrack-reporte.csv"',
    },
  });
});

reportsRoutes.post('/reports/export-sheets', requireAuth, async (c) => {
  const body = await c.req.json<{
    title?: string;
    start?: string;
    end?: string;
    userId?: string;
  }>();
  const token = await getValidAccessToken(c.env, c.env.DB, c.get('userId'));
  if (!token) {
    return c.json({ error: 'Reconecta Google para exportar a Sheets.' }, 400);
  }

  const entries = await queryEntries(
    c.env.DB,
    c.get('userId'),
    c.get('userRole'),
    body.start || '1970-01-01',
    body.end || '2099-12-31',
    body.userId || 'all'
  );

  const rows: string[][] = [
    [
      'Fecha',
      'Colaborador',
      'Proyecto',
      'Tarea',
      'Inicio',
      'Fin',
      'Minutos',
      'Nota',
    ],
  ];
  for (const e of entries) {
    rows.push([
      e.date,
      e.userId,
      e.projectId,
      e.taskId,
      e.startTime,
      e.endTime,
      String(e.durationMinutes),
      e.note,
    ]);
  }

  const url = await createSpreadsheetWithRows(
    token,
    body.title || `TimeTrack ${bogotaDateFromIso(new Date().toISOString())}`,
    rows
  );
  return c.json({ url });
});