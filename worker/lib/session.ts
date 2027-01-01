import type { D1Database } from '@cloudflare/workers-types';
import type { Context } from 'hono';
import type { Env, AppVars } from '../env';
import { hashToken, randomToken } from './crypto';

export const SESSION_COOKIE = 'tt_session';
const SESSION_DAYS = 14;

export async function createSession(
  db: D1Database,
  userId: string
): Promise<{ token: string; expiresAt: number }> {
  const token = randomToken();
  const hashed = await hashToken(token);
  const expiresAt = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  await db
    .prepare(
      'INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)'
    )
    .bind(hashed, userId, expiresAt)
    .run();
  return { token, expiresAt };
}

export function sessionCookie(
  token: string,
  expiresAt: number,
  secure = true
): string {
  const maxAge = Math.floor((expiresAt - Date.now()) / 1000);
  const flags = `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  return `${SESSION_COOKIE}=${token}; ${flags}`;
}

export function clearSessionCookie(secure = true): string {
  const flags = `Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
  return `${SESSION_COOKIE}=; ${flags}`;
}

export function getSessionTokenFromRequest(c: Context): string | null {
  const cookie = c.req.header('Cookie') || '';
  const match = cookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export async function resolveSessionUser(
  c: Context<{ Bindings: Env; Variables: AppVars }>
): Promise<{ userId: string; role: 'admin' | 'employee'; email: string } | null> {
  const token = getSessionTokenFromRequest(c);
  if (!token) return null;
  const hashed = await hashToken(token);
  const row = await c.env.DB.prepare(
    `SELECT s.user_id, u.role, u.email, u.active
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ?`
  )
    .bind(hashed, Date.now())
    .first<{ user_id: string; role: 'admin' | 'employee'; email: string; active: number }>();
  if (!row || !row.active) return null;
  return { userId: row.user_id, role: row.role, email: row.email };
}

export async function deleteSession(
  c: Context<{ Bindings: Env; Variables: AppVars }>
): Promise<void> {
  const token = getSessionTokenFromRequest(c);
  if (!token) return;
  const hashed = await hashToken(token);
  await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(hashed).run();
}

export function isAdminEmail(env: Env, email: string): boolean {
  const list = (env.ADMIN_EMAILS || 'digital@theideasfactory.com.co')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(email.toLowerCase());
}