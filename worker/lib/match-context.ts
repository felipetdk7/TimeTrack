import type { D1Database } from '@cloudflare/workers-types';
import type {
  AdminPrefixRule,
  HistoryEntry,
  LearnedRule,
  UserContainsRule,
  MatchContext,
} from './calendar-parser';
import { loadLearnedRules } from './match-memory';

export async function loadAdminPrefixRules(db: D1Database): Promise<AdminPrefixRule[]> {
  const rows =
    (
      await db
        .prepare('SELECT prefix, project_id, task_id FROM calendar_admin_prefix_rules')
        .all<{ prefix: string; project_id: string; task_id: string | null }>()
    ).results || [];
  return rows.map((r) => ({ prefix: r.prefix, projectId: r.project_id, taskId: r.task_id }));
}

export async function loadContainsRules(db: D1Database, userId: string): Promise<UserContainsRule[]> {
  const rows =
    (
      await db
        .prepare('SELECT pattern_key, project_id, task_id FROM calendar_user_contains_rules WHERE user_id = ?')
        .bind(userId)
        .all<{ pattern_key: string; project_id: string; task_id: string | null }>()
    ).results || [];
  return rows.map((r) => ({ patternKey: r.pattern_key, projectId: r.project_id, taskId: r.task_id }));
}

export async function loadHistoryEntries(db: D1Database, userId: string): Promise<HistoryEntry[]> {
  const rows =
    (
      await db
        .prepare(
          `SELECT e.description, e.project_id, e.task_id, t.name AS task_name
           FROM time_entries e LEFT JOIN tasks t ON t.id = e.task_id
           WHERE e.user_id = ? AND e.is_running = 0
           ORDER BY e.started_at DESC LIMIT 2000`
        )
        .bind(userId)
        .all<{ description: string; project_id: string; task_id: string | null; task_name: string | null }>()
    ).results || [];
  return rows.map((r) => ({
    description: r.description || '',
    projectId: r.project_id,
    taskId: r.task_id,
    taskName: r.task_name,
  }));
}

export async function loadMatchInputs(
  db: D1Database,
  userId: string
): Promise<{ learned: LearnedRule[]; context: MatchContext }> {
  const [learned, adminPrefixRules, containsRules, historyEntries] = await Promise.all([
    loadLearnedRules(db, userId),
    loadAdminPrefixRules(db),
    loadContainsRules(db, userId),
    loadHistoryEntries(db, userId),
  ]);
  return { learned, context: { adminPrefixRules, containsRules, historyEntries } };
}
