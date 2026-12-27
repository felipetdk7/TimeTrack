import { createMiddleware } from 'hono/factory';
import type { Env, AppVars } from '../env';
import { resolveSessionUser } from '../lib/session';

export const requireAuth = createMiddleware<{
  Bindings: Env;
  Variables: AppVars;
}>(async (c, next) => {
  const user = await resolveSessionUser(c);
  if (!user) {
    return c.json({ error: 'No autenticado' }, 401);
  }
  c.set('userId', user.userId);
  c.set('userRole', user.role);
  c.set('userEmail', user.email);
  await next();
});

export const requireAdmin = createMiddleware<{
  Bindings: Env;
  Variables: AppVars;
}>(async (c, next) => {
  if (c.get('userRole') !== 'admin') {
    return c.json({ error: 'Requiere rol Admin' }, 403);
  }
  await next();
});