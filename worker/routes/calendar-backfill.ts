import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { loadSyncedEvents } from '../lib/calendar-confirm';
import {
  backfillStatements,
  legacyEvent,
  loadLegacyEntries,
  planBackfill,
} from '../lib/calendar-legacy';
import { fetchCalendarEvents, getValidAccessToken } from '../lib/google';
import { bogotaDateString } from '../lib/bogota';

export const calendarBackfillRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

// Dry-run unless dryRun is explicitly false.
calendarBackfillRoutes.post('/admin/calendar-backfill', requireAuth, requireAdmin, async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'Solicitud inválida.' }, 400);
  }
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    return c.json({ error: 'dryRun debe ser true o false.' }, 400);
  }
  const userId = typeof body.userId === 'string' && body.userId ? body.userId : c.get('userId');
  const user = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
  if (!user) return c.json({ error: 'Usuario no encontrado.' }, 404);

  const synced = await loadSyncedEvents(c.env.DB, userId);
  const known = new Map(synced.events.map((e) => [e.id, e]));
  let live = false;
  try {
    const token = await getValidAccessToken(c.env, c.env.DB, userId);
    if (token) {
      const events = await fetchCalendarEvents(
        token,
        bogotaDateString(-31) + 'T00:00:00-05:00',
        bogotaDateString(7) + 'T23:59:59-05:00'
      );
      for (const e of events) known.set(e.id, e);
      live = true;
    }
  } catch {
    // Use the last saved web sync.
  }

  const plan = planBackfill([...known.values()].map(legacyEvent), await loadLegacyEntries(c.env.DB, userId));
  const dryRun = body.dryRun !== false;
  let linked = 0;
  if (!dryRun && plan.links.length > 0) {
    const results = await c.env.DB.batch(backfillStatements(c.env.DB, plan.links));
    linked = results.reduce((n, r) => n + (r.meta?.changes || 0), 0);
  }
  return c.json({ dryRun, liveCalendar: live, linked, links: plan.links, skipped: plan.skipped });
});
