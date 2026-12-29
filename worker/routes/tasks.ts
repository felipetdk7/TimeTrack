import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';

export const taskRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

const STATUSES = ['To do', 'In progress', 'Done'];
const PERMISSION =
  "(assignee_id = ? OR ((assignee_id IS NULL OR assignee_id = '') AND (created_by = ? OR EXISTS (SELECT 1 FROM time_entries te WHERE te.task_id = tasks.id AND te.user_id = ?))))";
const FORBIDDEN = 'No tienes permiso para modificar esta tarea.';

const NORMALIZED_STATUS =
  "(CASE WHEN t.status IN ('In progress', 'Done') THEN t.status ELSE 'To do' END)";

taskRoutes.put('/tasks/order', requireAuth, async (c) => {
  const userId = c.get('userId');
  const admin = c.get('userRole') === 'admin' ? 1 : 0;

  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  const body = raw as Record<string, unknown>;
  if (
    Object.keys(body).some((key) => key !== 'status' && key !== 'orderedTaskIds') ||
    typeof body.status !== 'string' ||
    !STATUSES.includes(body.status) ||
    !Array.isArray(body.orderedTaskIds) ||
    body.orderedTaskIds.length > 5000 ||
    body.orderedTaskIds.some((id) => typeof id !== 'string' || !id) ||
    new Set(body.orderedTaskIds).size !== body.orderedTaskIds.length
  ) {
    return c.json({ error: 'Orden de tareas inválido.' }, 400);
  }

  const status = body.status;
  const ids = body.orderedTaskIds as string[];
  const submitted = JSON.stringify(ids);

  // Matches the Tareas board: assigned tasks and tasks with the user's time entries.
  // JSON keeps the number of bound parameters constant for large boards.
  const scope =
    '(?1 = 1 OR t.assignee_id = ?2 OR EXISTS (SELECT 1 FROM time_entries te WHERE te.task_id = t.id AND te.user_id = ?2))';

  const found = await c.env.DB.prepare(
    'SELECT j.value AS id, t.active, ' + NORMALIZED_STATUS + ' AS status, ' +
    't.id AS existing_id, ' + scope + ' AS visible ' +
    'FROM json_each(?3) j LEFT JOIN tasks t ON t.id = j.value'
  )
    .bind(admin, userId, submitted)
    .all<{
      id: string;
      active: number | null;
      status: string;
      existing_id: string | null;
      visible: number | null;
    }>();

  for (const row of found.results || []) {
    if (!row.existing_id || row.active !== 1) {
      return c.json({ error: 'Tarea no encontrada.' }, 404);
    }
    if (!row.visible) {
      return c.json({ error: 'No tienes permiso para ordenar esta tarea.' }, 403);
    }
    if (row.status !== status) {
      return c.json(
        { error: 'El estado de una tarea cambió. Actualiza el tablero.' },
        409
      );
    }
  }

  // Keep previously ordered cards that a partial request omitted.
  const omitted = await c.env.DB.prepare(
    'SELECT t.id FROM user_task_order o JOIN tasks t ON t.id = o.task_id ' +
    'WHERE o.user_id = ?2 AND t.active = 1 AND ' + scope + ' AND ' +
    NORMALIZED_STATUS + ' = ?3 AND t.id NOT IN (SELECT value FROM json_each(?4)) ' +
    'ORDER BY o.position, t.rowid'
  )
    .bind(admin, userId, status, submitted)
    .all<{ id: string }>();

  const finalIds = ids.concat((omitted.results || []).map((row) => row.id));
  const now = new Date().toISOString();

  await c.env.DB.batch([
    c.env.DB.prepare(
      'DELETE FROM user_task_order WHERE user_id = ? AND task_id NOT IN (SELECT id FROM tasks WHERE active = 1)'
    ).bind(userId),
    c.env.DB.prepare(
      'INSERT INTO user_task_order (user_id, task_id, position, updated_at) ' +
      'SELECT ?2, t.id, j.key, ?5 FROM json_each(?4) j JOIN tasks t ON t.id = j.value ' +
      'WHERE t.active = 1 AND ' + scope + ' AND ' + NORMALIZED_STATUS + ' = ?3 ' +
      'ON CONFLICT(user_id, task_id) DO UPDATE SET ' +
      'position = excluded.position, updated_at = excluded.updated_at'
    ).bind(admin, userId, status, JSON.stringify(finalIds), now),
  ]);

  return c.json({ ok: true, status, orderedTaskIds: finalIds });
});

taskRoutes.patch('/tasks/:id', requireAuth, async (c) => {
  const userId = c.get('userId');
  const isAdmin = c.get('userRole') === 'admin';
  const id = c.req.param('id');

  const task = await c.env.DB.prepare(
    `SELECT id, name, status, project_id, ${PERMISSION} AS allowed
     FROM tasks WHERE id = ? AND active = 1`
  )
    .bind(userId, userId, userId, id)
    .first<{ id: string; name: string; status: string; project_id: string; allowed: number | null }>();

  if (!task) return c.json({ error: 'Tarea no encontrada.' }, 404);
  if (!isAdmin && !task.allowed) return c.json({ error: FORBIDDEN }, 403);

  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  const body = raw as Record<string, unknown>;
  const allowedFields = ['status', 'name', 'assigneeId', 'estimatedHours'];
  const keys = Object.keys(body);
  if (keys.length === 0 || keys.some((key) => !allowedFields.includes(key))) {
    return c.json({ error: 'Campos de tarea inválidos.' }, 400);
  }
  if (!isAdmin && keys.some((key) => key !== 'status')) {
    return c.json({ error: 'Solo puedes cambiar el estado de esta tarea.' }, 403);
  }

  const sets: string[] = [];
  const values: (string | number | null)[] = [];

  if ('status' in body) {
    if (typeof body.status !== 'string' || !STATUSES.includes(body.status)) {
      return c.json({ error: 'Estado de tarea inválido.' }, 400);
    }
    sets.push('status = ?');
    values.push(body.status);
  }
  if ('name' in body) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return c.json({ error: 'El nombre de la tarea es obligatorio.' }, 400);
    }
    const name = body.name.trim();
    const duplicate = await c.env.DB.prepare(
      'SELECT id FROM tasks WHERE project_id = ? AND name = ? AND id <> ?'
    )
      .bind(task.project_id, name, id)
      .first();
    if (duplicate) {
      return c.json({ error: 'Ya existe una tarea con ese nombre en este proyecto.' }, 409);
    }
    sets.push('name = ?');
    values.push(name);
  }
  if ('assigneeId' in body) {
    const assignee = body.assigneeId;
    if (assignee !== null && typeof assignee !== 'string') {
      return c.json({ error: 'Responsable inválido.' }, 400);
    }
    if (assignee) {
      const user = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?')
        .bind(assignee)
        .first();
      if (!user) return c.json({ error: 'Responsable no encontrado.' }, 400);
    }
    sets.push('assignee_id = ?');
    values.push(assignee || null);
  }
  if ('estimatedHours' in body) {
    const hours = body.estimatedHours;
    if (hours === null) {
      sets.push('estimated_hours = 0', 'unestimated = 1');
    } else {
      if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0) {
        return c.json({ error: 'Horas estimadas inválidas.' }, 400);
      }
      sets.push('estimated_hours = ?', 'unestimated = 0');
      values.push(hours);
    }
  }

  const permissionClause = isAdmin ? '' : ` AND ${PERMISSION}`;
  const permissionValues = isAdmin ? [] : [userId, userId, userId];
  try {
    const updated = await c.env.DB.prepare(
      `UPDATE tasks SET ${sets.join(', ')}
       WHERE id = ? AND active = 1${permissionClause}
       RETURNING id, status`
    )
      .bind(...values, id, ...permissionValues)
      .first<{ id: string; status: string }>();
    if (!updated) return c.json({ error: FORBIDDEN }, 403);
    return c.json({ ok: true, task: updated });
  } catch (error) {
    if (error instanceof Error && error.message.includes('UNIQUE')) {
      return c.json({ error: 'Ya existe una tarea con ese nombre en este proyecto.' }, 409);
    }
    throw error;
  }
});
