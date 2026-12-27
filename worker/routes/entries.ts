import type { D1Database } from '@cloudflare/workers-types';
import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';
import { entryTimesToIso, mapEntry } from '../lib/mappers';
import {
  hasOverlap,
  isEntryLocked,
  loadLockDays,
} from '../lib/entries-logic';
import { bogotaDateFromIso, bogotaTimeFromIso } from '../lib/bogota';
import { randomId } from '../lib/crypto';

export const entriesRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

async function allEntrySlices(
  db: D1Database,
  userId: string,
  role: 'admin' | 'employee'
) {
  const sql =
    role === 'admin'
      ? `SELECT id, user_id, started_at, ended_at FROM time_entries WHERE is_running = 0`
      : `SELECT id, user_id, started_at, ended_at FROM time_entries WHERE user_id = ? AND is_running = 0`;
  const result =
    role === 'admin'
      ? await db.prepare(sql).all()
      : await db.prepare(sql).bind(userId).all();
  return (result.results || []).map((r) => {
    const row = r as {
      id: string;
      user_id: string;
      started_at: string;
      ended_at: string;
    };
    return {
      id: row.id,
      userId: row.user_id,
      date: bogotaDateFromIso(row.started_at),
      startTime: bogotaTimeFromIso(row.started_at),
      endTime: bogotaTimeFromIso(row.ended_at),
    };
  });
}

entriesRoutes.get('/entries', requireAuth, async (c) => {
  const userId = c.get('userId');
  const role = c.get('userRole');
  const targetUser = c.req.query('userId');
  if (
    role !== 'admin' &&
    targetUser &&
    (targetUser === 'all' || targetUser !== userId)
  ) {
    return c.json({ error: 'No autorizado' }, 403);
  }
  const sql =
    role === 'admin'
      ? targetUser && targetUser !== 'all'
        ? `SELECT * FROM time_entries WHERE user_id = ? AND is_running = 0 ORDER BY started_at DESC`
        : `SELECT * FROM time_entries WHERE is_running = 0 ORDER BY started_at DESC LIMIT 5000`
      : `SELECT * FROM time_entries WHERE user_id = ? AND is_running = 0 ORDER BY started_at DESC`;

  const result =
    role === 'admin'
      ? targetUser && targetUser !== 'all'
        ? await c.env.DB.prepare(sql).bind(targetUser).all()
        : await c.env.DB.prepare(sql).all()
      : await c.env.DB.prepare(sql).bind(userId).all();

  return c.json({
    entries: (result.results || []).map((r) =>
      mapEntry(r as Parameters<typeof mapEntry>[0])
    ),
  });
});

entriesRoutes.post('/entries', requireAuth, async (c) => {
  const body = await c.req.json<{
    userId?: string;
    projectId: string;
    taskId: string;
    date: string;
    startTime: string;
    endTime: string;
    note?: string;
    source?: string;
    calendarEventId?: string;
  }>();

  const requesterId = c.get('userId');
  const role = c.get('userRole');
  const entryUserId = body.userId || requesterId;
  if (role !== 'admin' && entryUserId !== requesterId) {
    return c.json({ error: 'No autorizado' }, 403);
  }

  const lockDays = await loadLockDays(c.env.DB);
  if (isEntryLocked(body.date, lockDays, role === 'admin')) {
    return c.json(
      {
        error: `Período cerrado (${lockDays} días).`,
      },
      400
    );
  }

  const slices = await allEntrySlices(c.env.DB, entryUserId, 'employee');
  if (
    hasOverlap(
      slices,
      entryUserId,
      body.date,
      body.startTime,
      body.endTime
    )
  ) {
    return c.json({ error: 'Cruce con otra entrada existente.' }, 400);
  }

  const { startedAt, endedAt, durationSeconds } = entryTimesToIso(
    body.date,
    body.startTime,
    body.endTime
  );

  if (body.calendarEventId) {
    const dup = await c.env.DB.prepare(
      `SELECT id FROM time_entries WHERE user_id = ? AND calendar_event_id = ?`
    )
      .bind(entryUserId, body.calendarEventId)
      .first();
    if (dup) {
      return c.json({ error: 'Evento de calendario ya registrado.' }, 400);
    }
  }

  const id = randomId('entry');
  await c.env.DB.prepare(
    `INSERT INTO time_entries (
      id, user_id, project_id, task_id, description, started_at, ended_at,
      duration_seconds, is_running, source, calendar_event_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  )
    .bind(
      id,
      entryUserId,
      body.projectId,
      body.taskId,
      body.note || '',
      startedAt,
      endedAt,
      durationSeconds,
      body.source || 'manual',
      body.calendarEventId || null
    )
    .run();

  const row = await c.env.DB.prepare('SELECT * FROM time_entries WHERE id = ?')
    .bind(id)
    .first();
  return c.json({ entry: row ? mapEntry(row as Parameters<typeof mapEntry>[0]) : null });
});

entriesRoutes.patch('/entries/:id', requireAuth, async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{
    date?: string;
    startTime?: string;
    endTime?: string;
    note?: string;
    projectId?: string;
    taskId?: string;
  }>();

  const existing = await c.env.DB.prepare('SELECT * FROM time_entries WHERE id = ?')
    .bind(id)
    .first<{
      id: string;
      user_id: string;
      started_at: string;
      ended_at: string | null;
      description: string;
      project_id: string;
      task_id: string;
      is_running: number;
    }>();
  if (!existing) return c.json({ error: 'No encontrado' }, 404);

  const role = c.get('userRole');
  const requesterId = c.get('userId');
  if (role !== 'admin' && existing.user_id !== requesterId) {
    return c.json({ error: 'No autorizado' }, 403);
  }

  const lockDays = await loadLockDays(c.env.DB);
  const date =
    body.date || bogotaDateFromIso(existing.started_at);
  if (
    isEntryLocked(bogotaDateFromIso(existing.started_at), lockDays, role === 'admin') ||
    isEntryLocked(date, lockDays, role === 'admin')
  ) {
    return c.json({ error: 'Entrada bloqueada.' }, 400);
  }

  const startTime =
    body.startTime || bogotaTimeFromIso(existing.started_at);
  const endTime =
    body.endTime ||
    (existing.ended_at ? bogotaTimeFromIso(existing.ended_at) : startTime);

  const slices = await allEntrySlices(c.env.DB, existing.user_id, 'employee');
  if (
    hasOverlap(slices, existing.user_id, date, startTime, endTime, id)
  ) {
    return c.json({ error: 'Cruce con otra entrada.' }, 400);
  }

  const { startedAt, endedAt, durationSeconds } = entryTimesToIso(
    date,
    startTime,
    endTime
  );

  await c.env.DB.prepare(
    `UPDATE time_entries SET
      project_id = ?, task_id = ?, description = ?, started_at = ?, ended_at = ?,
      duration_seconds = ?, updated_at = datetime('now')
     WHERE id = ?`
  )
    .bind(
      body.projectId || existing.project_id,
      body.taskId || existing.task_id,
      body.note ?? existing.description,
      startedAt,
      endedAt,
      durationSeconds,
      id
    )
    .run();

  const row = await c.env.DB.prepare('SELECT * FROM time_entries WHERE id = ?')
    .bind(id)
    .first();
  return c.json({ entry: row ? mapEntry(row as Parameters<typeof mapEntry>[0]) : null });
});

entriesRoutes.delete('/entries/:id', requireAuth, async (c) => {
  const id = c.req.param('id');
  const existing = await c.env.DB.prepare(
    'SELECT user_id, started_at, is_running FROM time_entries WHERE id = ?'
  )
    .bind(id)
    .first<{ user_id: string; started_at: string; is_running: number }>();
  if (!existing) return c.json({ error: 'No encontrado' }, 404);

  const role = c.get('userRole');
  if (role !== 'admin' && existing.user_id !== c.get('userId')) {
    return c.json({ error: 'No autorizado' }, 403);
  }

  const lockDays = await loadLockDays(c.env.DB);
  if (
    isEntryLocked(
      bogotaDateFromIso(existing.started_at),
      lockDays,
      role === 'admin'
    )
  ) {
    return c.json({ error: 'Entrada bloqueada.' }, 400);
  }

  await c.env.DB.prepare('DELETE FROM time_entries WHERE id = ?').bind(id).run();
  return c.json({ ok: true });
});