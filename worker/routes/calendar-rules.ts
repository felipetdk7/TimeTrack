import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { normalizeCalendarText } from '../lib/calendar-parser';

export const calendarRuleRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

function cleanText(value: unknown, max = 200): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s+/g, ' ');
  if (!text || text.length > max) return null;
  return text;
}

async function validTarget(
  db: D1Database,
  projectId: unknown,
  taskId: unknown
): Promise<{ error: string } | { projectId: string; taskId: string | null }> {
  if (typeof projectId !== 'string' || !projectId) return { error: 'Selecciona un proyecto.' };
  const project = await db
    .prepare('SELECT id FROM projects WHERE id = ? AND active = 1')
    .bind(projectId)
    .first();
  if (!project) return { error: 'Proyecto no encontrado.' };
  if (taskId === undefined || taskId === null || taskId === '') return { projectId, taskId: null };
  if (typeof taskId !== 'string') return { error: 'Tarea inválida.' };
  const task = await db
    .prepare('SELECT id FROM tasks WHERE id = ? AND project_id = ? AND active = 1')
    .bind(taskId, projectId)
    .first();
  if (!task) return { error: 'La tarea no pertenece a ese proyecto.' };
  return { projectId, taskId };
}

async function readBody(c: { req: { json: <T>() => Promise<T> } }) {
  try {
    const body = await c.req.json<Record<string, unknown>>();
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    return body;
  } catch {
    return null;
  }
}

// ---------- Admin client-prefix rules ----------

const adminRuleSelect = `SELECT r.id, r.prefix, r.project_id, r.task_id, r.created_at, r.updated_at,
  p.name AS project_name, t.name AS task_name
  FROM calendar_admin_prefix_rules r
  JOIN projects p ON p.id = r.project_id
  LEFT JOIN tasks t ON t.id = r.task_id`;

function mapAdminRule(r: Record<string, unknown>) {
  return {
    id: r.id,
    prefix: r.prefix,
    projectId: r.project_id,
    projectName: r.project_name,
    taskId: r.task_id,
    taskName: r.task_name,
    updatedAt: r.updated_at,
  };
}

calendarRuleRoutes.get('/admin/calendar-prefix-rules', requireAuth, requireAdmin, async (c) => {
  const rows = await c.env.DB.prepare(adminRuleSelect + ' ORDER BY r.prefix').all<Record<string, unknown>>();
  return c.json({ rules: (rows.results || []).map(mapAdminRule) });
});

calendarRuleRoutes.post('/admin/calendar-prefix-rules', requireAuth, requireAdmin, async (c) => {
  const body = await readBody(c);
  if (!body) return c.json({ error: 'Solicitud inválida.' }, 400);
  const prefix = cleanText(body.prefix, 100);
  const key = prefix ? normalizeCalendarText(prefix) : '';
  if (!prefix || !key) return c.json({ error: 'Indica el prefijo, por ejemplo "ATT -".' }, 400);
  const target = await validTarget(c.env.DB, body.projectId, body.taskId);
  if ('error' in target) return c.json({ error: target.error }, 400);
  const dup = await c.env.DB.prepare('SELECT id FROM calendar_admin_prefix_rules WHERE prefix_key = ?')
    .bind(key)
    .first();
  if (dup) return c.json({ error: 'Ya existe una regla para ese prefijo.' }, 409);
  const id = 'apr-' + crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO calendar_admin_prefix_rules (id, prefix, prefix_key, project_id, task_id, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, prefix, key, target.projectId, target.taskId, c.get('userId'), now, now)
    .run();
  const row = await c.env.DB.prepare(adminRuleSelect + ' WHERE r.id = ?').bind(id).first<Record<string, unknown>>();
  return c.json({ rule: row ? mapAdminRule(row) : null }, 201);
});

calendarRuleRoutes.put('/admin/calendar-prefix-rules/:id', requireAuth, requireAdmin, async (c) => {
  const id = c.req.param('id');
  const body = await readBody(c);
  if (!body) return c.json({ error: 'Solicitud inválida.' }, 400);
  const current = await c.env.DB.prepare('SELECT id FROM calendar_admin_prefix_rules WHERE id = ?').bind(id).first();
  if (!current) return c.json({ error: 'Regla no encontrada.' }, 404);
  const prefix = cleanText(body.prefix, 100);
  const key = prefix ? normalizeCalendarText(prefix) : '';
  if (!prefix || !key) return c.json({ error: 'Indica el prefijo, por ejemplo "ATT -".' }, 400);
  const target = await validTarget(c.env.DB, body.projectId, body.taskId);
  if ('error' in target) return c.json({ error: target.error }, 400);
  const dup = await c.env.DB.prepare('SELECT id FROM calendar_admin_prefix_rules WHERE prefix_key = ? AND id <> ?')
    .bind(key, id)
    .first();
  if (dup) return c.json({ error: 'Ya existe una regla para ese prefijo.' }, 409);
  await c.env.DB.prepare(
    'UPDATE calendar_admin_prefix_rules SET prefix = ?, prefix_key = ?, project_id = ?, task_id = ?, updated_at = ? WHERE id = ?'
  )
    .bind(prefix, key, target.projectId, target.taskId, new Date().toISOString(), id)
    .run();
  const row = await c.env.DB.prepare(adminRuleSelect + ' WHERE r.id = ?').bind(id).first<Record<string, unknown>>();
  return c.json({ rule: row ? mapAdminRule(row) : null });
});

calendarRuleRoutes.delete('/admin/calendar-prefix-rules/:id', requireAuth, requireAdmin, async (c) => {
  const id = c.req.param('id');
  const current = await c.env.DB.prepare('SELECT id FROM calendar_admin_prefix_rules WHERE id = ?').bind(id).first();
  if (!current) return c.json({ error: 'Regla no encontrada.' }, 404);
  await c.env.DB.prepare('DELETE FROM calendar_admin_prefix_rules WHERE id = ?').bind(id).run();
  return c.json({ ok: true });
});

// ---------- User rules ("Mis reglas") ----------

type UserRuleType = 'exact_title' | 'prefix' | 'contains';

async function listUserRules(db: D1Database, userId: string) {
  const learned =
    (
      await db
        .prepare(
          `SELECT r.id, r.pattern_type, r.pattern_key, r.project_id, r.task_id, r.hit_count, r.updated_at,
                  p.name AS project_name, t.name AS task_name
           FROM calendar_match_rules r
           JOIN projects p ON p.id = r.project_id
           LEFT JOIN tasks t ON t.id = r.task_id
           WHERE r.user_id = ?`
        )
        .bind(userId)
        .all<Record<string, unknown>>()
    ).results || [];
  const contains =
    (
      await db
        .prepare(
          `SELECT r.id, r.pattern, r.project_id, r.task_id, r.hit_count, r.updated_at,
                  p.name AS project_name, t.name AS task_name
           FROM calendar_user_contains_rules r
           JOIN projects p ON p.id = r.project_id
           LEFT JOIN tasks t ON t.id = r.task_id
           WHERE r.user_id = ?`
        )
        .bind(userId)
        .all<Record<string, unknown>>()
    ).results || [];
  const rules = [
    ...learned.map((r) => ({
      id: r.id as string,
      type: r.pattern_type as UserRuleType,
      pattern: r.pattern_key as string,
      projectId: r.project_id,
      projectName: r.project_name,
      taskId: r.task_id,
      taskName: r.task_name,
      hitCount: r.hit_count,
      updatedAt: r.updated_at,
      learned: true,
    })),
    ...contains.map((r) => ({
      id: r.id as string,
      type: 'contains' as UserRuleType,
      pattern: r.pattern as string,
      projectId: r.project_id,
      projectName: r.project_name,
      taskId: r.task_id,
      taskName: r.task_name,
      hitCount: r.hit_count,
      updatedAt: r.updated_at,
      learned: false,
    })),
  ];
  rules.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return rules;
}

function parseType(value: unknown): UserRuleType | null {
  return value === 'exact_title' || value === 'prefix' || value === 'contains' ? value : null;
}

function patternKeyFor(type: UserRuleType, pattern: string): string {
  return normalizeCalendarText(pattern);
}

calendarRuleRoutes.get('/calendar/my-rules', requireAuth, async (c) => {
  return c.json({ rules: await listUserRules(c.env.DB, c.get('userId')) });
});

calendarRuleRoutes.post('/calendar/my-rules', requireAuth, async (c) => {
  const userId = c.get('userId');
  const body = await readBody(c);
  if (!body) return c.json({ error: 'Solicitud inválida.' }, 400);
  const type = parseType(body.type ?? 'contains');
  if (!type) return c.json({ error: 'Tipo de regla inválido.' }, 400);
  const pattern = cleanText(body.pattern);
  const key = pattern ? patternKeyFor(type, pattern) : '';
  if (!pattern || key.length < 2) return c.json({ error: 'Indica el texto del título (mínimo 2 caracteres).' }, 400);
  const target = await validTarget(c.env.DB, body.projectId, body.taskId);
  if ('error' in target) return c.json({ error: target.error }, 400);
  const now = new Date().toISOString();
  if (type === 'contains') {
    await c.env.DB.prepare(
      `INSERT INTO calendar_user_contains_rules (id, user_id, pattern, pattern_key, project_id, task_id, hit_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(user_id, pattern_key) DO UPDATE SET
         pattern = excluded.pattern, project_id = excluded.project_id, task_id = excluded.task_id, updated_at = excluded.updated_at`
    )
      .bind('ucr-' + crypto.randomUUID(), userId, pattern, key, target.projectId, target.taskId, now)
      .run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO calendar_match_rules (id, user_id, pattern_type, pattern_key, project_id, task_id, hit_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(user_id, pattern_type, pattern_key) DO UPDATE SET
         project_id = excluded.project_id, task_id = excluded.task_id, updated_at = excluded.updated_at`
    )
      .bind('cmr-' + crypto.randomUUID(), userId, type, key, target.projectId, target.taskId, now)
      .run();
  }
  return c.json({ rules: await listUserRules(c.env.DB, userId) }, 201);
});

calendarRuleRoutes.put('/calendar/my-rules/:id', requireAuth, async (c) => {
  const userId = c.get('userId');
  const id = c.req.param('id');
  const body = await readBody(c);
  if (!body) return c.json({ error: 'Solicitud inválida.' }, 400);
  const learned = await c.env.DB.prepare(
    'SELECT id, pattern_type, pattern_key FROM calendar_match_rules WHERE id = ? AND user_id = ?'
  )
    .bind(id, userId)
    .first<{ id: string; pattern_type: UserRuleType; pattern_key: string }>();
  const contains = learned
    ? null
    : await c.env.DB.prepare(
        'SELECT id, pattern_key FROM calendar_user_contains_rules WHERE id = ? AND user_id = ?'
      )
        .bind(id, userId)
        .first<{ id: string; pattern_key: string }>();
  if (!learned && !contains) return c.json({ error: 'Regla no encontrada.' }, 404);

  const currentType: UserRuleType = learned ? learned.pattern_type : 'contains';
  const type = body.type === undefined ? currentType : parseType(body.type);
  if (!type) return c.json({ error: 'Tipo de regla inválido.' }, 400);
  const currentPattern = learned ? learned.pattern_key : contains!.pattern_key;
  const pattern = body.pattern === undefined ? currentPattern : cleanText(body.pattern);
  const key = pattern ? patternKeyFor(type, pattern) : '';
  if (!pattern || key.length < 2) return c.json({ error: 'Indica el texto del título (mínimo 2 caracteres).' }, 400);

  const existingTarget = learned
    ? await c.env.DB.prepare('SELECT project_id, task_id FROM calendar_match_rules WHERE id = ?').bind(id).first<{ project_id: string; task_id: string | null }>()
    : await c.env.DB.prepare('SELECT project_id, task_id FROM calendar_user_contains_rules WHERE id = ?').bind(id).first<{ project_id: string; task_id: string | null }>();
  const projectId = body.projectId === undefined ? existingTarget?.project_id : body.projectId;
  const taskId = body.taskId === undefined && body.projectId === undefined ? existingTarget?.task_id : body.taskId;
  const target = await validTarget(c.env.DB, projectId, taskId);
  if ('error' in target) return c.json({ error: target.error }, 400);
  const now = new Date().toISOString();

  try {
    if (type === currentType) {
      if (learned) {
        await c.env.DB.prepare(
          'UPDATE calendar_match_rules SET pattern_key = ?, project_id = ?, task_id = ?, updated_at = ? WHERE id = ? AND user_id = ?'
        )
          .bind(key, target.projectId, target.taskId, now, id, userId)
          .run();
      } else {
        await c.env.DB.prepare(
          'UPDATE calendar_user_contains_rules SET pattern = ?, pattern_key = ?, project_id = ?, task_id = ?, updated_at = ? WHERE id = ? AND user_id = ?'
        )
          .bind(pattern, key, target.projectId, target.taskId, now, id, userId)
          .run();
      }
    } else {
      // Moving between the learned table and the contains table.
      const statements = [];
      if (learned) statements.push(c.env.DB.prepare('DELETE FROM calendar_match_rules WHERE id = ? AND user_id = ?').bind(id, userId));
      else statements.push(c.env.DB.prepare('DELETE FROM calendar_user_contains_rules WHERE id = ? AND user_id = ?').bind(id, userId));
      if (type === 'contains') {
        statements.push(
          c.env.DB.prepare(
            `INSERT INTO calendar_user_contains_rules (id, user_id, pattern, pattern_key, project_id, task_id, hit_count, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
          ).bind('ucr-' + crypto.randomUUID(), userId, pattern, key, target.projectId, target.taskId, now)
        );
      } else {
        statements.push(
          c.env.DB.prepare(
            `INSERT INTO calendar_match_rules (id, user_id, pattern_type, pattern_key, project_id, task_id, hit_count, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
          ).bind('cmr-' + crypto.randomUUID(), userId, type, key, target.projectId, target.taskId, now)
        );
      }
      await c.env.DB.batch(statements);
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes('UNIQUE')) {
      return c.json({ error: 'Ya tienes una regla con ese texto.' }, 409);
    }
    throw e;
  }
  return c.json({ rules: await listUserRules(c.env.DB, userId) });
});

calendarRuleRoutes.delete('/calendar/my-rules/:id', requireAuth, async (c) => {
  const userId = c.get('userId');
  const id = c.req.param('id');
  const a = await c.env.DB.prepare('DELETE FROM calendar_match_rules WHERE id = ? AND user_id = ?').bind(id, userId).run();
  const b = await c.env.DB.prepare('DELETE FROM calendar_user_contains_rules WHERE id = ? AND user_id = ?').bind(id, userId).run();
  const changed = (a.meta?.changes || 0) + (b.meta?.changes || 0);
  if (!changed) return c.json({ error: 'Regla no encontrada.' }, 404);
  return c.json({ rules: await listUserRules(c.env.DB, userId) });
});
