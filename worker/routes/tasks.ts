import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';

export const taskRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

const STATUSES = ['To do', 'In progress', 'Done'];
const PERMISSION =
  "(assignee_id = ? OR ((assignee_id IS NULL OR assignee_id = '') AND (created_by = ? OR EXISTS (SELECT 1 FROM time_entries te WHERE te.task_id = tasks.id AND te.user_id = ?))))";
const FORBIDDEN = 'No tienes permiso para modificar esta tarea.';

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
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0) {
      return c.json({ error: 'Horas estimadas inválidas.' }, 400);
    }
    sets.push('estimated_hours = ?');
    values.push(hours);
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
