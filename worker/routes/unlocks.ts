import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { bogotaDateString } from '../lib/bogota';
import { loadLockDays } from '../lib/entries-logic';
import { listUnlockRequests, loadActiveUnlocks } from '../lib/unlocks';
import { dateDiff, isValidDate, periodOverview } from '../../src/data/periods';

export const unlockRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

async function readBody(req: { json: () => Promise<unknown> }): Promise<Record<string, unknown> | null> {
  const body = await req.json().catch(() => null);
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}

unlockRoutes.get('/unlock-requests', requireAuth, async (c) => {
  const userId = c.get('userId');
  const isAdmin = c.get('userRole') === 'admin';
  const lockDays = await loadLockDays(c.env.DB);
  const requests = await listUnlockRequests(c.env.DB, userId);
  const unlocks = await loadActiveUnlocks(c.env.DB, userId);
  let pendingCount = 0;
  if (isAdmin) {
    const row = await c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM period_unlock_requests WHERE status = 'pending'"
    ).first<{ n: number }>();
    pendingCount = Number(row?.n || 0);
  }
  const adminRequests = isAdmin ? await listUnlockRequests(c.env.DB) : [];
  return c.json({
    period: periodOverview(bogotaDateString(0), lockDays),
    requests,
    unlocks,
    pendingCount,
    adminRequests,
  });
});

unlockRoutes.post('/unlock-requests', requireAuth, async (c) => {
  const body = await readBody(c.req);
  if (!body) return c.json({ error: 'Solicitud inválida.' }, 400);
  const startDate = body.startDate;
  const endDate = body.endDate === undefined || body.endDate === null || body.endDate === '' ? startDate : body.endDate;
  if (!isValidDate(startDate) || !isValidDate(endDate)) {
    return c.json({ error: 'Indica fechas válidas (AAAA-MM-DD).' }, 400);
  }
  if (endDate < startDate) {
    return c.json({ error: 'La fecha final no puede ser anterior a la inicial.' }, 400);
  }
  if (dateDiff(startDate, endDate) >= 31) {
    return c.json({ error: 'Puedes solicitar un máximo de 31 días por solicitud.' }, 400);
  }
  if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') {
    return c.json({ error: 'El motivo debe ser texto.' }, 400);
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length > 1000) {
    return c.json({ error: 'El motivo admite un máximo de 1000 caracteres.' }, 400);
  }
  if (c.get('userRole') === 'admin') {
    return c.json({ error: 'Los administradores no necesitan solicitar apertura.' }, 400);
  }
  const today = bogotaDateString(0);
  const lockDays = await loadLockDays(c.env.DB);
  const period = periodOverview(today, lockDays);
  if (!period.enabled || !period.lastLockedDate || startDate > period.lastLockedDate) {
    return c.json({ error: 'Esas fechas no están bloqueadas.' }, 400);
  }
  if (endDate > today) {
    return c.json({ error: 'No puedes solicitar fechas futuras.' }, 400);
  }

  const userId = c.get('userId');
  const id = 'unlock-' + crypto.randomUUID();
  const result = await c.env.DB.prepare(
    "INSERT INTO period_unlock_requests (id, user_id, start_date, end_date, reason, status, created_at) " +
      "SELECT ?1, ?2, ?3, ?4, ?5, 'pending', ?6 WHERE NOT EXISTS (" +
      "SELECT 1 FROM period_unlock_requests WHERE user_id = ?2 AND status = 'pending' AND start_date <= ?4 AND end_date >= ?3)"
  )
    .bind(id, userId, startDate, endDate, reason, new Date().toISOString())
    .run();
  if (!result.meta.changes) {
    return c.json({ error: 'Ya tienes una solicitud pendiente que incluye esas fechas.' }, 409);
  }
  const requests = await listUnlockRequests(c.env.DB, userId);
  return c.json({ request: requests.find((r) => r.id === id) }, 201);
});

unlockRoutes.get('/admin/unlock-requests', requireAuth, requireAdmin, async (c) => {
  const requests = await listUnlockRequests(c.env.DB);
  const row = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM period_unlock_requests WHERE status = 'pending'"
  ).first<{ n: number }>();
  return c.json({ requests, pendingCount: Number(row?.n || 0) });
});

unlockRoutes.post('/admin/unlock-requests/:id/decision', requireAuth, requireAdmin, async (c) => {
  const body = await readBody(c.req);
  if (!body) return c.json({ error: 'Solicitud inválida.' }, 400);
  if (body.action !== 'approve' && body.action !== 'reject') {
    return c.json({ error: 'Indica si apruebas o rechazas la solicitud.' }, 400);
  }
  if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
    return c.json({ error: 'La nota debe ser texto.' }, 400);
  }
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (note.length > 1000) {
    return c.json({ error: 'La nota admite un máximo de 1000 caracteres.' }, 400);
  }
  let expiresAt: number | null = null;
  if (body.action === 'approve') {
    const hours = body.expiresInHours === undefined ? 48 : body.expiresInHours;
    if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 720) {
      return c.json({ error: 'La duración debe ser un número entero entre 1 y 720 horas.' }, 400);
    }
    expiresAt = Date.now() + hours * 3600000;
  }
  const id = c.req.param('id');
  const result = await c.env.DB.prepare(
    "UPDATE period_unlock_requests SET status = ?, decided_by = ?, decided_at = ?, admin_note = ?, expires_at = ? WHERE id = ? AND status = 'pending'"
  )
    .bind(
      body.action === 'approve' ? 'approved' : 'rejected',
      c.get('userId'),
      new Date().toISOString(),
      note,
      expiresAt,
      id
    )
    .run();
  if (!result.meta.changes) {
    const existing = await c.env.DB.prepare('SELECT status FROM period_unlock_requests WHERE id = ?')
      .bind(id)
      .first();
    if (!existing) return c.json({ error: 'Solicitud no encontrada.' }, 404);
    return c.json({ error: 'Esta solicitud ya fue resuelta.' }, 409);
  }
  return c.json({ ok: true, expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString() });
});
