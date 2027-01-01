import { Hono } from 'hono';
import type { Env, AppVars } from './env';
import { healthRoutes } from './routes/health';
import { authRoutes } from './routes/auth';
import { bootstrapRoutes } from './routes/bootstrap';
import { entriesRoutes } from './routes/entries';
import { timerRoutes } from './routes/timer';
import { adminRoutes } from './routes/admin';
import { calendarRoutes } from './routes/calendar';
import { calendarBackfillRoutes } from './routes/calendar-backfill';
import { unlockRoutes } from './routes/unlocks';
import { timesheetRoutes } from './routes/timesheet';
import { taskAssignmentRoutes } from './routes/task-assignment';
import { calendarRuleRoutes } from './routes/calendar-rules';
import { reportsRoutes } from './routes/reports';
import { sheetsRoutes } from './routes/sheets';
import { tokenRoutes } from './routes/tokens';
import { taskRoutes } from './routes/tasks';

const app = new Hono<{ Bindings: Env; Variables: AppVars }>();

app.route('/api', healthRoutes);
app.route('/api/auth', authRoutes);
app.route('/api', bootstrapRoutes);
app.get('/api/catalog', async (c) => {
  const url = new URL(c.req.url);
  url.pathname = '/api/bootstrap';
  return app.fetch(new Request(url.toString(), c.req.raw), c.env, c.executionCtx);
});
app.route('/api', entriesRoutes);
app.route('/api', timerRoutes);
app.route('/api', adminRoutes);
app.route('/api', calendarRoutes);
app.route('/api', calendarBackfillRoutes);
app.route('/api', unlockRoutes);
app.route('/api', taskAssignmentRoutes);
app.route('/api', timesheetRoutes);
app.route('/api', calendarRuleRoutes);
app.route('/api', reportsRoutes);
app.route('/api', sheetsRoutes);
app.route('/api', tokenRoutes);
app.route('/api', taskRoutes);

export default app;
