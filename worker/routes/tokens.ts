import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import { requireAuth } from '../middleware/auth';
import { hashToken } from '../lib/crypto';

export const tokenRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

function randomHex(bytes: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

tokenRoutes.get('/tokens', requireAuth, async (c) => {
  const userId = c.get('userId');
  const rows =
    (
      await c.env.DB.prepare(
        'SELECT id, name, token_prefix, created_at, last_used_at FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC'
      )
        .bind(userId)
        .all<{
          id: string;
          name: string;
          token_prefix: string;
          created_at: string;
          last_used_at: string | null;
        }>()
    ).results || [];
  return c.json({
    tokens: rows.map((r) => ({
      id: r.id,
      name: r.name,
      tokenPrefix: r.token_prefix,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
    })),
  });
});

tokenRoutes.post('/tokens', requireAuth, async (c) => {
  const userId = c.get('userId');
  const body = await c.req.json<{ name?: string }>().catch(() => ({ name: '' }));
  const name = (body.name || '').trim() || 'Token';
  if (name.length > 80) {
    return c.json({ error: 'El nombre es demasiado largo.' }, 400);
  }
  const raw = 'tt_live_' + randomHex(16);
  const hash = await hashToken(raw);
  const id = 'tok-' + crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const prefix = raw.slice(0, 12);
  await c.env.DB.prepare(
    'INSERT INTO api_tokens (id, user_id, name, token_hash, token_prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  )
    .bind(id, userId, name, hash, prefix, createdAt)
    .run();
  return c.json({
    id,
    name,
    token: raw,
    tokenPrefix: prefix,
    createdAt,
  });
});

tokenRoutes.delete('/tokens/:id', requireAuth, async (c) => {
  const userId = c.get('userId');
  const id = c.req.param('id');
  const row = await c.env.DB.prepare(
    'SELECT id, user_id, revoked_at FROM api_tokens WHERE id = ?'
  )
    .bind(id)
    .first<{ id: string; user_id: string; revoked_at: string | null }>();
  if (!row || row.user_id !== userId) {
    return c.json({ error: 'Token no encontrado.' }, 404);
  }
  if (!row.revoked_at) {
    await c.env.DB.prepare(
      'UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ?'
    )
      .bind(new Date().toISOString(), id, userId)
      .run();
  }
  return c.json({ ok: true });
});
