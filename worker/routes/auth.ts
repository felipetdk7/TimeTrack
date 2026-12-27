import { Hono } from 'hono';
import type { Env, AppVars } from '../env';
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  isAdminEmail,
  resolveSessionUser,
  sessionCookie,
} from '../lib/session';
import { exchangeCodeForTokens, googleAuthUrl } from '../lib/google';
import { encryptSecret, randomId } from '../lib/crypto';
import { mapUser } from '../lib/mappers';
import { getSettings } from '../lib/settings';

const STATE_COOKIE = 'tt_oauth_state';

export const authRoutes = new Hono<{ Bindings: Env; Variables: AppVars }>();

authRoutes.get('/google', async (c) => {
  if (!c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_REDIRECT_URI) {
    return c.json({ error: 'OAuth no configurado' }, 503);
  }
  const state = crypto.randomUUID();
  const url = googleAuthUrl(c.env, state);
  const headers = new Headers();
  headers.append(
    'Set-Cookie',
    `${STATE_COOKIE}=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure`
  );
  headers.set('Location', url);
  return new Response(null, { status: 302, headers });
});

authRoutes.get('/google/callback', async (c) => {
  const code = c.req.query('code');
  const state = c.req.query('state');
  const cookie = c.req.header('Cookie') || '';
  const stateMatch = cookie.match(new RegExp(`${STATE_COOKIE}=([^;]+)`));
  const savedState = stateMatch?.[1];
  if (!code || !state || !savedState || state !== savedState) {
    return c.redirect('/?auth_error=invalid_state');
  }
  try {
    const tokens = await exchangeCodeForTokens(c.env, code);
    const profileRes = await fetch(
      'https://www.googleapis.com/oauth2/v3/userinfo',
      { headers: { Authorization: `Bearer ${tokens.access_token}` } }
    );
    if (!profileRes.ok) throw new Error('profile fetch failed');
    const profile = (await profileRes.json()) as {
      sub: string;
      email?: string;
      name?: string;
      picture?: string;
    };
    const email = (profile.email || '').toLowerCase();
    if (!email) return c.redirect('/?auth_error=no_email');

    const allowedDomain = (c.env.ALLOWED_DOMAIN || '').trim().toLowerCase();
    const settings = await getSettings(c.env.DB);
    const domainFilter = (settings.companyDomain || allowedDomain).trim().toLowerCase();
    if (domainFilter && !email.endsWith(`@${domainFilter}`)) {
      return c.redirect(`/?auth_error=domain&expected=${domainFilter}`);
    }

    const role = isAdminEmail(c.env, email) ? 'admin' : 'employee';
    const existing = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?')
      .bind(email)
      .first<{ id: string }>();

    const userId = existing?.id || randomId('user');
    const encAccess = await encryptSecret(
      tokens.access_token,
      c.env.SESSION_SECRET
    );
    const encRefresh = tokens.refresh_token
      ? await encryptSecret(tokens.refresh_token, c.env.SESSION_SECRET)
      : null;
    const expiresAt = Date.now() + tokens.expires_in * 1000;

    if (existing) {
      await c.env.DB.prepare(
        `UPDATE users SET name = ?, avatar_url = ?, role = ?, google_sub = ?,
         google_access_token_enc = ?, google_refresh_token_enc = COALESCE(?, google_refresh_token_enc),
         token_expires_at = ?, updated_at = datetime('now') WHERE id = ?`
      )
        .bind(
          profile.name || email.split('@')[0],
          profile.picture || null,
          role,
          profile.sub,
          encAccess,
          encRefresh,
          expiresAt,
          userId
        )
        .run();
    } else {
      await c.env.DB.prepare(
        `INSERT INTO users (id, email, name, avatar_url, role, google_sub,
         google_access_token_enc, google_refresh_token_enc, token_expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          userId,
          email,
          profile.name || email.split('@')[0],
          profile.picture || null,
          role,
          profile.sub,
          encAccess,
          encRefresh,
          expiresAt
        )
        .run();
    }

    const session = await createSession(c.env.DB, userId);
    const headers = new Headers();
    const secureCookies = c.env.ENVIRONMENT === 'production';
    headers.append(
      'Set-Cookie',
      sessionCookie(session.token, session.expiresAt, secureCookies)
    );
    headers.append(
      'Set-Cookie',
      `${STATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`
    );
    headers.set('Location', '/');
    return new Response(null, { status: 302, headers });
  } catch {
    return c.redirect('/?auth_error=oauth_failed');
  }
});

authRoutes.get('/me', async (c) => {
  const session = await resolveSessionUser(c);
  if (!session) {
    return c.json({ user: null });
  }
  const row = await c.env.DB.prepare(
    'SELECT id, email, name, avatar_url, role FROM users WHERE id = ?'
  )
    .bind(session.userId)
    .first<{
      id: string;
      email: string;
      name: string;
      avatar_url: string | null;
      role: 'admin' | 'employee';
    }>();
  if (!row) return c.json({ user: null });
  return c.json({ user: mapUser(row) });
});

authRoutes.post('/logout', async (c) => {
  await deleteSession(c);
  const headers = new Headers({ 'Content-Type': 'application/json' });
  headers.append(
    'Set-Cookie',
    clearSessionCookie(c.env.ENVIRONMENT === 'production')
  );
  return new Response(JSON.stringify({ ok: true }), { headers });
});

authRoutes.post('/dev-login', async (c) => {
  if (c.env.ENVIRONMENT === 'production') {
    return c.json({ error: 'Not found' }, 404);
  }
  const body = (await c.req.json<{ email?: string }>().catch(
    () => ({}) as { email?: string }
  )) as { email?: string };
  const email = (body.email || 'digital@theideasfactory.com.co').toLowerCase();
  const role = isAdminEmail(c.env, email) ? 'admin' : 'employee';
  const existing = await c.env.DB.prepare(
    'SELECT id, email, name, avatar_url, role FROM users WHERE email = ?'
  )
    .bind(email)
    .first<{
      id: string;
      email: string;
      name: string;
      avatar_url: string | null;
      role: 'admin' | 'employee';
    }>();

  let userId: string;
  if (existing) {
    userId = existing.id;
    await c.env.DB.prepare(
      `UPDATE users SET role = ?, updated_at = datetime('now') WHERE id = ?`
    )
      .bind(role, userId)
      .run();
  } else {
    userId = randomId('user');
    await c.env.DB.prepare(
      `INSERT INTO users (id, email, name, role) VALUES (?, ?, ?, ?)`
    )
      .bind(userId, email, email.split('@')[0], role)
      .run();
  }

  const session = await createSession(c.env.DB, userId);
  const row = await c.env.DB.prepare(
    'SELECT id, email, name, avatar_url, role FROM users WHERE id = ?'
  )
    .bind(userId)
    .first<{
      id: string;
      email: string;
      name: string;
      avatar_url: string | null;
      role: 'admin' | 'employee';
    }>();

  const headers = new Headers({ 'Content-Type': 'application/json' });
  headers.append(
    'Set-Cookie',
    sessionCookie(
      session.token,
      session.expiresAt,
      c.env.ENVIRONMENT === 'production'
    )
  );
  return new Response(JSON.stringify({ user: row ? mapUser(row) : null }), {
    headers,
  });
});