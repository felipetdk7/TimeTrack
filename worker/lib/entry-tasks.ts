import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';

export function estimateColumns(value: unknown): [number, number] {
  if (value === undefined || value === null || value === '') return [0, 1];
  return [value as number, 0];
}

export function isAbsent(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function isClockTime(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value);
}

export function validateEntryTime(date: unknown, start: unknown, end: unknown): string | null {
  if (!isCalendarDate(date)) return 'Fecha inválida. Usa YYYY-MM-DD.';
  if (!isClockTime(start) || !isClockTime(end)) return 'Horario inválido. Usa HH:MM.';
  if (end.slice(0, 5) <= start.slice(0, 5)) {
    return 'La hora de fin debe ser posterior a la de inicio.';
  }
  return null;
}

export type ResolvedTask =
  | { error: string; status: 400 | 404 }
  | {
      error?: undefined;
      id: string | null;
      name: string;
      willCreate: boolean;
      willReactivate: boolean;
      writes: (db: D1Database) => D1PreparedStatement[];
      // SQL expression that resolves the task inside the same transaction.
      expr: string;
      params: unknown[];
      general: boolean;
    };

type TaskRow = { id: string; name: string; project_id: string; active: number };

const GENERAL_SQL =
  "(SELECT id FROM tasks WHERE project_id = ? AND lower(trim(name)) = 'general' " +
  "ORDER BY active DESC, (name = 'General') DESC, rowid LIMIT 1)";

export async function resolveEntryTask(
  db: D1Database,
  options: {
    userId: string;
    projectId: unknown;
    taskId?: unknown;
    taskTitle?: unknown;
    strictProject?: boolean;
  }
): Promise<ResolvedTask> {
  const { projectId, taskId, taskTitle, userId } = options;
  if (typeof projectId !== 'string' || !projectId) {
    return { error: 'Proyecto no encontrado.', status: 404 };
  }
  if (!isAbsent(taskId) && typeof taskId !== 'string') {
    return { error: 'Tarea inválida.', status: 400 };
  }
  if (!isAbsent(taskTitle) && typeof taskTitle !== 'string') {
    return { error: 'Tarea inválida.', status: 400 };
  }

  const project = await db
    .prepare('SELECT id, active FROM projects WHERE id = ?')
    .bind(projectId)
    .first<{ id: string; active: number }>();
  if (!project || ((options.strictProject || isAbsent(taskId)) && project.active !== 1)) {
    return { error: 'Proyecto no encontrado.', status: 404 };
  }

  if (!isAbsent(taskId)) {
    const task = await db
      .prepare('SELECT id, name, project_id, active FROM tasks WHERE id = ?')
      .bind(taskId)
      .first<TaskRow>();
    if (options.strictProject) {
      if (!task || task.project_id !== projectId || task.active !== 1) {
        return { error: 'La tarea no pertenece a ese proyecto.', status: 400 };
      }
    } else if (!task) {
      return { error: 'Tarea no encontrada.', status: 404 };
    }
    return {
      id: task!.id,
      name: task!.name,
      willCreate: false,
      willReactivate: false,
      writes: () => [],
      expr: '?',
      params: [task!.id],
      general: false,
    };
  }

  if (!isAbsent(taskTitle)) {
    const name = (taskTitle as string).trim();
    const existing = await db
      .prepare(
        'SELECT id, name, project_id, active FROM tasks WHERE project_id = ? AND lower(name) = lower(?) ORDER BY active DESC, rowid LIMIT 1'
      )
      .bind(projectId, name)
      .first<TaskRow>();
    const newId = 'task-' + crypto.randomUUID();
    const expr =
      '(SELECT id FROM tasks WHERE project_id = ? AND lower(name) = lower(?) ORDER BY active DESC, rowid LIMIT 1)';
    return {
      id: existing?.id ?? null,
      name: existing?.name ?? name,
      willCreate: !existing,
      willReactivate: Boolean(existing && existing.active !== 1),
      writes: (d) => [
        d.prepare(
          `INSERT INTO tasks (id, project_id, name, status, assignee_id, estimated_hours, unestimated, active, created_by)
           SELECT ?, ?, ?, 'To do', ?, 0, 1, 1, ?
           WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE project_id = ? AND lower(name) = lower(?))
           ON CONFLICT(project_id, name) DO NOTHING`
        ).bind(newId, projectId, name, userId, userId, projectId, name),
        d.prepare(
          `UPDATE tasks SET active = 1, assignee_id = COALESCE(assignee_id, ?)
           WHERE id = (SELECT id FROM tasks WHERE project_id = ? AND lower(name) = lower(?) ORDER BY active DESC, rowid LIMIT 1)`
        ).bind(userId, projectId, name),
      ],
      expr,
      params: [projectId, name],
      general: false,
    };
  }

  const existing = await db
    .prepare(
      `SELECT id, name, project_id, active FROM tasks WHERE id = ${GENERAL_SQL}`
    )
    .bind(projectId)
    .first<TaskRow>();
  const newId = 'task-' + crypto.randomUUID();
  return {
    id: existing?.id ?? null,
    name: existing?.name ?? 'General',
    willCreate: !existing,
    willReactivate: Boolean(existing && existing.active !== 1),
    general: true,
    writes: (d) => {
      const writes: D1PreparedStatement[] = [];
      if (existing && existing.active !== 1) {
        writes.push(d.prepare('UPDATE tasks SET active = 1 WHERE id = ?').bind(existing.id));
      }
      if (!existing) {
        writes.push(
          d.prepare(
            `INSERT INTO tasks (id, project_id, name, status, assignee_id, estimated_hours, unestimated, active, created_by)
             SELECT ?, ?, 'General', 'To do', NULL, 0, 1, 1, NULL
             WHERE NOT EXISTS (
               SELECT 1 FROM tasks WHERE project_id = ? AND lower(trim(name)) = 'general'
             )
             ON CONFLICT(project_id, name) DO NOTHING`
          ).bind(newId, projectId, projectId)
        );
      }
      return writes;
    },
    expr: existing && existing.active === 1 ? '?' : GENERAL_SQL,
    params: existing && existing.active === 1 ? [existing.id] : [projectId],
  };
}

export type ResolvedEntryTask = Extract<ResolvedTask, { expr: string }>;

export async function writeEntryWithTask(
  db: D1Database,
  task: ResolvedEntryTask,
  entry: {
    id: string;
    userId: string;
    projectId: string;
    description: string;
    startedAt: string;
    endedAt: string;
    durationSeconds: number;
    source: string;
    calendarEventId: string | null;
  },
  after: D1PreparedStatement[] = []
): Promise<void> {
  const insert = db
    .prepare(
      `INSERT INTO time_entries (
        id, user_id, project_id, task_id, description, started_at, ended_at,
        duration_seconds, is_running, source, calendar_event_id
      ) VALUES (?, ?, ?, ${task.expr}, ?, ?, ?, ?, 0, ?, ?)`
    )
    .bind(
      entry.id,
      entry.userId,
      entry.projectId,
      ...task.params,
      entry.description,
      entry.startedAt,
      entry.endedAt,
      entry.durationSeconds,
      entry.source,
      entry.calendarEventId
    );
  await db.batch([...task.writes(db), insert, ...after]);
}

export function entryWriteError(e: unknown): string {
  const message = e instanceof Error ? e.message : '';
  if (message.includes('UNIQUE') && message.includes('calendar_event_id')) {
    return 'Evento ya registrado.';
  }
  if (message.includes('FOREIGN KEY')) {
    return 'No se pudo registrar: el proyecto, la tarea o el usuario no es válido.';
  }
  return 'No se pudo registrar el tiempo.';
}
