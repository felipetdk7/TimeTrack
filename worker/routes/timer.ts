import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';
import { randomId } from '../lib/crypto';
import { entryTimesToIso, mapEntry } from '../lib/mappers';
import { loadUserLock } from '../lib/unlocks';
import { bogotaDateFromIso, bogotaTimeFromIso } from '../lib/bogota';
import { hasOverlap } from '../lib/entries-logic';

export const timerRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

type Running = {
  id: string;
  started_at: string;
  project_id: string;
  task_id: string;
};

type PreparedStop =
  | {
      ok: true;
      statement: D1PreparedStatement;
    }
  | {
      ok: false;
      status: 400 | 409;
      locked?: boolean;
      body: { error: string; suggested?: Record<string, string> };
    };

async function getRunning(db: D1Database, userId: string) {
  return db
    .prepare('SELECT id, started_at, project_id, task_id FROM time_entries WHERE user_id = ? AND is_running = 1 LIMIT 1')
    .bind(userId)
    .first<Running>();
}

async function prepareStop(
  db: D1Database,
  userId: string,
  role: string,
  running: Running,
  endedAt: string,
  note: string
): Promise<PreparedStop> {
  const date = bogotaDateFromIso(running.started_at);
  const startTime = bogotaTimeFromIso(running.started_at);
  const endTime = bogotaTimeFromIso(endedAt);

  const { isLocked } = await loadUserLock(db, userId, role === 'admin');
  if (isLocked(date)) {
    return { ok: false, status: 400, locked: true, body: { error: 'Período cerrado para registrar.' } };
  }

  const slices = (
    await db
      .prepare('SELECT id, user_id, started_at, ended_at FROM time_entries WHERE user_id = ? AND is_running = 0')
      .bind(userId)
      .all<{ id: string; user_id: string; started_at: string; ended_at: string }>()
  ).results?.map((row) => ({
    id: row.id,
    userId: row.user_id,
    date: bogotaDateFromIso(row.started_at),
    startTime: bogotaTimeFromIso(row.started_at),
    endTime: bogotaTimeFromIso(row.ended_at),
  })) || [];

  let times = entryTimesToIso(date, startTime, endTime);
  let overlapEnd = endTime;

  // A timer that crossed midnight keeps its actual elapsed time and end timestamp.
  if (bogotaDateFromIso(endedAt) !== date) {
    const started = new Date(running.started_at).getTime();
    const durationSeconds = Math.max(60, Math.floor((new Date(endedAt).getTime() - started) / 1000));
    times = {
      startedAt: times.startedAt,
      endedAt: endedAt,
      durationSeconds,
    };
    overlapEnd = '23:59';
  }

  if (hasOverlap(slices, userId, date, startTime, overlapEnd)) {
    return {
      ok: false,
      status: 409,
      body: {
        error: 'El tiempo registrado se cruza con otra entrada. Ingrésalo manualmente.',
        suggested: { date, startTime, endTime, projectId: running.project_id, taskId: running.task_id },
      },
    };
  }

  return {
    ok: true,
    statement: db
      .prepare(
        'UPDATE time_entries SET description = ?, started_at = ?, ended_at = ?, duration_seconds = ?, ' +
          "is_running = 0, updated_at = datetime('now') WHERE id = ? AND user_id = ? AND is_running = 1"
      )
      .bind(note, times.startedAt, times.endedAt, times.durationSeconds, running.id, userId),
  };
}

async function entryOf(db: D1Database, id: string) {
  const row = await db.prepare('SELECT * FROM time_entries WHERE id = ?').bind(id).first();
  return row ? mapEntry(row as Parameters<typeof mapEntry>[0]) : null;
}

timerRoutes.get('/timer', requireAuth, async (c) => {
  const running = await getRunning(c.env.DB, c.get('userId'));
  return c.json({
    timer: running
      ? { taskId: running.task_id, startTime: running.started_at }
      : { taskId: null, startTime: null },
  });
});

// Starts a timer. If the user already has one running, it is saved and replaced atomically.
timerRoutes.post('/timer/start', requireAuth, async (c) => {
  const body = await c.req
    .json<{ taskId?: string; projectId?: string; note?: string }>()
    .catch(() => null);
  if (!body || typeof body.taskId !== 'string' || !body.taskId || typeof body.projectId !== 'string' || !body.projectId) {
    return c.json({ error: 'Selecciona un proyecto y una tarea.' }, 400);
  }
  if (body.note != null && typeof body.note !== 'string') {
    return c.json({ error: 'Nota inválida.' }, 400);
  }
  const { taskId, projectId } = body;
  const userId = c.get('userId');
  const db = c.env.DB;

  const task = await db
    .prepare('SELECT id, project_id, active FROM tasks WHERE id = ?')
    .bind(taskId)
    .first<{ id: string; project_id: string; active: number }>();
  if (!task || !task.active || task.project_id !== projectId) {
    return c.json({ error: 'La tarea no está disponible en ese proyecto.' }, 400);
  }

  const running = await getRunning(db, userId);
  if (running && running.task_id === taskId && running.project_id === projectId) {
    return c.json({
      timer: { taskId, startTime: running.started_at },
      entryId: running.id,
      unchanged: true,
    });
  }

  const now = new Date().toISOString();
  const id = randomId('entry');
  let stopped = null;
  try {
    if (running) {
      const previous = await prepareStop(db, userId, c.get('userRole'), running, now, body.note || '');
      if (!previous.ok) {
        return c.json(
          {
            ...previous.body,
            error:
              'No se cambió el temporizador porque el anterior no se pudo guardar. ' + previous.body.error,
          },
          previous.status
        );
      }
      const insert = db
        .prepare(
          "INSERT INTO time_entries (id, user_id, project_id, task_id, description, started_at, is_running, source) " +
            "SELECT ?, ?, ?, ?, '', ?, 1, 'timer' " +
            'WHERE changes() = 1 AND NOT EXISTS (SELECT 1 FROM time_entries WHERE user_id = ? AND is_running = 1)'
        )
        .bind(id, userId, projectId, taskId, now, userId);
      const results = await db.batch([previous.statement, insert]);
      if (!results[0].meta.changes || !results[1].meta.changes) {
        return c.json({ error: 'El temporizador cambió en otra ventana. Actualiza la página.' }, 409);
      }
      stopped = await entryOf(db, running.id);
    } else {
      await db
        .prepare(
          'INSERT INTO time_entries (id, user_id, project_id, task_id, description, started_at, is_running, source) ' +
            "VALUES (?, ?, ?, ?, '', ?, 1, 'timer')"
        )
        .bind(id, userId, projectId, taskId, now)
        .run();
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : '';
    if (message.includes('UNIQUE')) {
      return c.json({ error: 'El temporizador cambió en otra ventana. Actualiza la página.' }, 409);
    }
    throw e;
  }

  return c.json({
    timer: { taskId, startTime: now },
    entryId: id,
    ...(stopped ? { stoppedEntry: stopped } : {}),
  });
});

timerRoutes.post('/timer/stop', requireAuth, async (c) => {
  const body = await c.req.json<{ note?: string; save?: boolean }>();
  const save = body.save !== false;
  const userId = c.get('userId');
  const db = c.env.DB;

  const running = await getRunning(db, userId);
  if (!running) {
    return c.json({ error: 'No hay temporizador activo.' }, 400);
  }

  if (!save) {
    await db
      .prepare('DELETE FROM time_entries WHERE id = ? AND user_id = ? AND is_running = 1')
      .bind(running.id, userId)
      .run();
    return c.json({ timer: { taskId: null, startTime: null } });
  }

  const prepared = await prepareStop(db, userId, c.get('userRole'), running, new Date().toISOString(), body.note || '');
  if (!prepared.ok) {
    if (prepared.locked) {
      await db
        .prepare('DELETE FROM time_entries WHERE id = ? AND user_id = ? AND is_running = 1')
        .bind(running.id, userId)
        .run();
    }
    return c.json(prepared.body, prepared.status);
  }
  const result = await prepared.statement.run();
  if (!result.meta.changes) {
    return c.json({ error: 'El temporizador cambió en otra ventana. Actualiza la página.' }, 409);
  }
  return c.json({
    timer: { taskId: null, startTime: null },
    entry: await entryOf(db, running.id),
  });
});
