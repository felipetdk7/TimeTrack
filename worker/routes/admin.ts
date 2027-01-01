import type { D1Database } from '@cloudflare/workers-types';
import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { randomId } from '../lib/crypto';
import { setSetting } from '../lib/settings';
import { estimateColumns } from '../lib/entry-tasks';

export const adminRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

adminRoutes.use('/admin/*', requireAuth, requireAdmin);

function normalizeHeader(h: string): string {
  return h
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
}

function importedEstimate(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : parseFloat(String(value).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function parseCatalogCsv(text: string): Array<{
  client: string;
  project: string;
  task: string;
}> {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const headers = lines[0].split(/[,;\t]/).map(normalizeHeader);
  const idxClient = headers.findIndex((h) =>
    ['client', 'cliente'].includes(h)
  );
  const idxProject = headers.findIndex((h) =>
    ['project', 'proyecto'].includes(h)
  );
  const idxTask = headers.findIndex((h) => ['task', 'tarea'].includes(h));
  const idxHours = headers.findIndex((h) =>
    ['horas', 'hours', 'estimado', 'est', 'estimatedhours', 'estimated_hours'].includes(h)
  );
  const rows: Array<{ client: string; project: string; task: string; estimatedHours?: number | null }> = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(/[,;\t]/);
    rows.push({
      client: (cols[idxClient] || 'General').trim(),
      project: (cols[idxProject] || '').trim(),
      task: (cols[idxTask] || '').trim(),
      estimatedHours: idxHours >= 0 ? importedEstimate(cols[idxHours]) : null,
    });
  }
  return rows.filter((r) => r.project);
}

async function upsertClient(
  db: D1Database,
  name: string
): Promise<string> {
  const key = name.trim();
  const existing = await db
    .prepare('SELECT id FROM clients WHERE lower(name) = lower(?)')
    .bind(key)
    .first<{ id: string }>();
  if (existing) return existing.id;
  const id = randomId('client');
  await db
    .prepare('INSERT INTO clients (id, name) VALUES (?, ?)')
    .bind(id, key)
    .run();
  return id;
}

async function upsertProject(
  db: D1Database,
  clientId: string,
  name: string,
  color = 'emerald'
): Promise<string> {
  const existing = await db
    .prepare(
      'SELECT id FROM projects WHERE client_id = ? AND lower(name) = lower(?)'
    )
    .bind(clientId, name.trim())
    .first<{ id: string }>();
  if (existing) return existing.id;
  const id = randomId('proj');
  await db
    .prepare(
      `INSERT INTO projects (id, client_id, name, color, active) VALUES (?, ?, ?, ?, 1)`
    )
    .bind(id, clientId, name.trim(), color)
    .run();
  return id;
}

async function upsertTask(
  db: D1Database,
  projectId: string,
  name: string,
  estimatedHours?: number | null
): Promise<boolean> {
  if (!name.trim()) return false;
  const existing = await db
    .prepare(
      'SELECT id FROM tasks WHERE project_id = ? AND lower(name) = lower(?)'
    )
    .bind(projectId, name.trim())
    .first();
  if (existing) return false;
  await db
    .prepare(
      `INSERT INTO tasks (id, project_id, name, status, estimated_hours, unestimated, active)
       VALUES (?, ?, ?, 'To do', ?, ?, 1)`
    )
    .bind(randomId('task'), projectId, name.trim(), ...estimateColumns(estimatedHours))
    .run();
  return true;
}

adminRoutes.post('/admin/import-catalog', async (c) => {
  const contentType = c.req.header('Content-Type') || '';
  let rows: Array<{ client: string; project: string; task: string; estimatedHours?: number | null }> = [];

  if (contentType.includes('text/csv') || contentType.includes('text/plain')) {
    const text = await c.req.text();
    rows = parseCatalogCsv(text);
  } else {
    const body = await c.req.json<{
      rows?: Array<{ Client?: string; Project?: string; Task?: string; client?: string; project?: string; task?: string; estimatedHours?: number | null }>;
    }>();
    rows = (body.rows || []).map((r) => ({
      client: (r.Client || r.client || 'General').trim(),
      project: (r.Project || r.project || '').trim(),
      task: (r.Task || r.task || '').trim(),
      estimatedHours: importedEstimate(r.estimatedHours),
    }));
  }

  let clientsUpserted = 0;
  let projectsUpserted = 0;
  let tasksAdded = 0;

  for (const row of rows) {
    if (!row.project) continue;
    const clientId = await upsertClient(c.env.DB, row.client || 'General');
    clientsUpserted++;
    const beforeProj = await c.env.DB.prepare(
      'SELECT id FROM projects WHERE client_id = ? AND lower(name) = lower(?)'
    )
      .bind(clientId, row.project)
      .first();
    const projectId = await upsertProject(
      c.env.DB,
      clientId,
      row.project
    );
    if (!beforeProj) projectsUpserted++;
    if (row.task) {
      const added = await upsertTask(c.env.DB, projectId, row.task, row.estimatedHours);
      if (added) tasksAdded++;
    }
  }

  return c.json({
    ok: true,
    clientsUpserted,
    projectsUpserted,
    tasksAdded,
    rowsProcessed: rows.length,
  });
});

adminRoutes.patch('/admin/settings', async (c) => {
  const body = await c.req.json<{ lockDays?: number; companyDomain?: string; weeklyGoalHours?: number }>();
  if (body.weeklyGoalHours !== undefined) {
    const goal = body.weeklyGoalHours;
    if (typeof goal !== 'number' || !Number.isFinite(goal) || goal <= 0 || goal > 168) {
      return c.json({ error: 'La meta semanal debe ser mayor que 0 y máximo 168 horas.' }, 400);
    }
    await setSetting(c.env.DB, 'weeklyGoalHours', String(goal));
  }
  if (body.lockDays !== undefined) {
    await setSetting(c.env.DB, 'lockDays', String(Math.max(0, body.lockDays)));
  }
  if (body.companyDomain !== undefined) {
    await setSetting(
      c.env.DB,
      'allowedDomain',
      body.companyDomain.trim()
    );
  }
  return c.json({ ok: true });
});

adminRoutes.post('/admin/clients', async (c) => {
  const { name, color } = await c.req.json<{ name: string; color?: string }>();
  const id = await upsertClient(c.env.DB, name);
  await c.env.DB.prepare('UPDATE clients SET color = ? WHERE id = ?')
    .bind(color || 'emerald', id)
    .run();
  return c.json({ id });
});

adminRoutes.post('/admin/projects', async (c) => {
  const body = await c.req.json<{
    name: string;
    client: string;
    color?: string;
  }>();
  const clientId = await upsertClient(c.env.DB, body.client);
  const id = await upsertProject(
    c.env.DB,
    clientId,
    body.name,
    body.color || 'emerald'
  );
  return c.json({ id });
});

adminRoutes.patch('/admin/projects/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<Partial<{ name: string; color: string; active: boolean }>>();
  await c.env.DB.prepare(
    `UPDATE projects SET
      name = COALESCE(?, name),
      color = COALESCE(?, color),
      active = COALESCE(?, active)
     WHERE id = ?`
  )
    .bind(
      body.name ?? null,
      body.color ?? null,
      body.active === undefined ? null : body.active ? 1 : 0,
      id
    )
    .run();
  return c.json({ ok: true });
});

adminRoutes.delete('/admin/projects/:id', async (c) => {
  const id = c.req.param('id');
  await c.env.DB.prepare('UPDATE projects SET active = 0 WHERE id = ?')
    .bind(id)
    .run();
  await c.env.DB.prepare('UPDATE tasks SET active = 0 WHERE project_id = ?')
    .bind(id)
    .run();
  return c.json({ ok: true });
});

adminRoutes.post('/admin/tasks', async (c) => {
  const body = await c.req.json<{
    projectId: string;
    name: string;
    status?: string;
    assigneeId?: string;
    estimatedHours?: number;
  }>();
  const id = randomId('task');
  await c.env.DB.prepare(
    `INSERT INTO tasks (id, project_id, name, status, assignee_id, estimated_hours, unestimated, active, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
  )
    .bind(
      id,
      body.projectId,
      body.name,
      body.status || 'To do',
      body.assigneeId || null,
      ...estimateColumns(body.estimatedHours),
      c.get('userId')
    )
    .run();
  return c.json({ id });
});

adminRoutes.patch('/admin/tasks/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{
    name?: string;
    status?: string;
    assigneeId?: string;
    estimatedHours?: number;
  }>();
  await c.env.DB.prepare(
    `UPDATE tasks SET
      name = COALESCE(?, name),
      status = COALESCE(?, status),
      assignee_id = COALESCE(?, assignee_id),
      estimated_hours = COALESCE(?, estimated_hours),
      unestimated = CASE WHEN ? THEN 0 ELSE unestimated END
     WHERE id = ?`
  )
    .bind(
      body.name ?? null,
      body.status ?? null,
      body.assigneeId ?? null,
      body.estimatedHours ?? null,
      body.estimatedHours != null ? 1 : 0,
      id
    )
    .run();
  return c.json({ ok: true });
});

adminRoutes.delete('/admin/tasks/:id', async (c) => {
  await c.env.DB.prepare('UPDATE tasks SET active = 0 WHERE id = ?')
    .bind(c.req.param('id'))
    .run();
  return c.json({ ok: true });
});

adminRoutes.post('/admin/users', async (c) => {
  const body = await c.req.json<{
    name: string;
    email: string;
    role: 'Admin' | 'Employee';
  }>();
  const email = body.email.trim().toLowerCase();
  const existing = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?')
    .bind(email)
    .first();
  if (existing) {
    return c.json({ error: 'Correo ya registrado' }, 400);
  }
  const id = randomId('user');
  const role = body.role === 'Admin' ? 'admin' : 'employee';
  await c.env.DB.prepare(
    `INSERT INTO users (id, email, name, role) VALUES (?, ?, ?, ?)`
  )
    .bind(id, email, body.name.trim(), role)
    .run();
  return c.json({ id });
});

adminRoutes.patch('/admin/users/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ role?: 'Admin' | 'Employee' }>();
  if (body.role) {
    const role = body.role === 'Admin' ? 'admin' : 'employee';
    await c.env.DB.prepare('UPDATE users SET role = ? WHERE id = ?')
      .bind(role, id)
      .run();
  }
  return c.json({ ok: true });
});

adminRoutes.delete('/admin/users/:id', async (c) => {
  const id = c.req.param('id');
  if (id === c.get('userId')) {
    return c.json({ error: 'No puedes eliminarte a ti mismo' }, 400);
  }
  await c.env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?')
    .bind(id)
    .run();
  return c.json({ ok: true });
});

adminRoutes.get('/admin/calendar-rules', async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT * FROM calendar_rules WHERE active = 1 ORDER BY priority DESC'
  ).all();
  return c.json({ rules: rows.results || [] });
});

adminRoutes.post('/admin/calendar-rules', async (c) => {
  const body = await c.req.json<{
    pattern: string;
    projectId?: string;
    taskId?: string;
    priority?: number;
  }>();
  const id = randomId('rule');
  await c.env.DB.prepare(
    `INSERT INTO calendar_rules (id, pattern, project_id, task_id, priority, active)
     VALUES (?, ?, ?, ?, ?, 1)`
  )
    .bind(
      id,
      body.pattern,
      body.projectId || null,
      body.taskId || null,
      body.priority ?? 0
    )
    .run();
  return c.json({ id });
});