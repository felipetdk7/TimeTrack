import type { D1Database } from '@cloudflare/workers-types';

export const ASSIGN_BACKFILL_QUERY =
  "SELECT t.id AS task_id, t.name AS task_name, p.name AS project_name, " +
  "COUNT(DISTINCT e.user_id) AS user_count, MIN(e.user_id) AS user_id, " +
  "SUM(COALESCE(e.duration_seconds, 0)) AS seconds " +
  "FROM tasks t JOIN projects p ON p.id = t.project_id " +
  "JOIN time_entries e ON e.task_id = t.id " +
  "WHERE (t.assignee_id IS NULL OR t.assignee_id = '') AND e.is_running = 0 " +
  "AND COALESCE(e.duration_seconds, 0) > 0 " +
  "GROUP BY t.id ORDER BY p.name, t.name";

// Only fills an unassigned task, and only if it still has exactly one user with completed time.
export const ASSIGN_BACKFILL_UPDATE =
  "UPDATE tasks SET assignee_id = ?1 " +
  "WHERE id = ?2 AND (assignee_id IS NULL OR assignee_id = '') " +
  "AND (SELECT COUNT(DISTINCT e.user_id) FROM time_entries e WHERE e.task_id = ?2 " +
  "AND e.is_running = 0 AND COALESCE(e.duration_seconds, 0) > 0) = 1 " +
  "AND (SELECT MIN(e.user_id) FROM time_entries e WHERE e.task_id = ?2 " +
  "AND e.is_running = 0 AND COALESCE(e.duration_seconds, 0) > 0) = ?1";

export type AssignmentRow = {
  task_id: string;
  task_name: string;
  project_name: string;
  user_count: number;
  user_id: string;
  seconds: number;
};

export async function planTaskAssignments(db: D1Database) {
  const rows = (await db.prepare(ASSIGN_BACKFILL_QUERY).all<AssignmentRow>()).results || [];
  const users = (await db.prepare('SELECT id, name, email, active FROM users').all<{
    id: string; name: string; email: string; active: number;
  }>()).results || [];
  const byId = new Map(users.map((u) => [u.id, u]));
  const assign = [];
  const skipped = [];
  for (const r of rows) {
    const base = {
      taskId: r.task_id,
      task: r.task_name,
      project: r.project_name,
      hours: Math.round((Number(r.seconds) / 3600) * 100) / 100,
    };
    const user = byId.get(r.user_id);
    if (Number(r.user_count) !== 1) {
      skipped.push({ ...base, reason: 'multiple_users' as const, users: Number(r.user_count) });
    } else if (!user || !user.active) {
      skipped.push({ ...base, reason: 'inactive_user' as const, users: 1 });
    } else {
      assign.push({ ...base, userId: user.id, userName: user.name, userEmail: user.email });
    }
  }
  return { assign, skipped };
}
