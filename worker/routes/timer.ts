import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';
import { randomId } from '../lib/crypto';
import { mapEntry } from '../lib/mappers';
import { loadUserLock } from '../lib/unlocks';
import { bogotaDateFromIso, bogotaTimeFromIso } from '../lib/bogota';
import {
  hasOverlap,
} from '../lib/entries-logic';
import { entryTimesToIso } from '../lib/mappers';

export const timerRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

timerRoutes.post('/timer/start', requireAuth, async (c) => {
  const { taskId, projectId } = await c.req.json<{
    taskId: string;
    projectId: string;
  }>();
  const userId = c.get('userId');

  const running = await c.env.DB.prepare(
    `SELECT id FROM time_entries WHERE user_id = ? AND is_running = 1`
  )
    .bind(userId)
    .first();
  if (running) {
    return c.json({ error: 'Ya hay un temporizador activo.' }, 400);
  }

  const startedAt = new Date().toISOString();
  const id = randomId('entry');
  await c.env.DB.prepare(
    `INSERT INTO time_entries (
      id, user_id, project_id, task_id, description, started_at, is_running, source
    ) VALUES (?, ?, ?, ?, '', ?, 1, 'timer')`
  )
    .bind(id, userId, projectId, taskId, startedAt)
    .run();

  return c.json({
    timer: { taskId, startTime: startedAt },
    entryId: id,
  });
});

timerRoutes.post('/timer/stop', requireAuth, async (c) => {
  const body = await c.req.json<{ note?: string; save?: boolean }>();
  const save = body.save !== false;
  const userId = c.get('userId');
  const role = c.get('userRole');

  const running = await c.env.DB.prepare(
    `SELECT * FROM time_entries WHERE user_id = ? AND is_running = 1 LIMIT 1`
  )
    .bind(userId)
    .first<{
      id: string;
      started_at: string;
      project_id: string;
      task_id: string;
    }>();
  if (!running) {
    return c.json({ error: 'No hay temporizador activo.' }, 400);
  }

  const endedAt = new Date().toISOString();
  if (!save) {
    await c.env.DB.prepare('DELETE FROM time_entries WHERE id = ?')
      .bind(running.id)
      .run();
    return c.json({ timer: { taskId: null, startTime: null } });
  }

  const date = bogotaDateFromIso(running.started_at);
  const startTime = bogotaTimeFromIso(running.started_at);
  let endTime = bogotaTimeFromIso(endedAt);

  const { isLocked } = await loadUserLock(c.env.DB, userId, role === 'admin');
  if (isLocked(date)) {
    await c.env.DB.prepare('DELETE FROM time_entries WHERE id = ?')
      .bind(running.id)
      .run();
    return c.json({ error: 'Período cerrado para registrar.' }, 400);
  }

  const slices = (
    await c.env.DB.prepare(
      `SELECT id, user_id, started_at, ended_at FROM time_entries WHERE user_id = ? AND is_running = 0`
    )
      .bind(userId)
      .all()
  ).results?.map((r) => {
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
  }) || [];

  if (hasOverlap(slices, userId, date, startTime, endTime)) {
    return c.json({
      error:
        'El tiempo registrado se cruza con otra entrada. Ingrésalo manualmente.',
      suggested: { date, startTime, endTime, projectId: running.project_id, taskId: running.task_id },
    }, 409);
  }

  const { startedAt, endedAt: endedIso, durationSeconds } = entryTimesToIso(
    date,
    startTime,
    endTime
  );

  await c.env.DB.prepare(
    `UPDATE time_entries SET
      description = ?, started_at = ?, ended_at = ?, duration_seconds = ?,
      is_running = 0, updated_at = datetime('now')
     WHERE id = ?`
  )
    .bind(body.note || '', startedAt, endedIso, durationSeconds, running.id)
    .run();

  const row = await c.env.DB.prepare('SELECT * FROM time_entries WHERE id = ?')
    .bind(running.id)
    .first();
  return c.json({
    timer: { taskId: null, startTime: null },
    entry: row ? mapEntry(row as Parameters<typeof mapEntry>[0]) : null,
  });
});