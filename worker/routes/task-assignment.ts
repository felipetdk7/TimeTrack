import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { ASSIGN_BACKFILL_UPDATE, planTaskAssignments } from '../lib/task-assignment';

export const taskAssignmentRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

// Dry-run unless dryRun is explicitly false.
taskAssignmentRoutes.post('/admin/task-assignment-backfill', requireAuth, requireAdmin, async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    return c.json({ error: 'dryRun debe ser true o false.' }, 400);
  }
  const plan = await planTaskAssignments(c.env.DB);
  const dryRun = body.dryRun !== false;
  let assigned = 0;
  if (!dryRun && plan.assign.length > 0) {
    const results = await c.env.DB.batch(
      plan.assign.map((a) => c.env.DB.prepare(ASSIGN_BACKFILL_UPDATE).bind(a.userId, a.taskId))
    );
    assigned = results.reduce((n, r) => n + (r.meta?.changes || 0), 0);
  }
  return c.json({ dryRun, assigned, ...plan });
});
