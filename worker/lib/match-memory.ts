import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import {
  calendarExactTitleKey,
  calendarPrefixKey,
} from './calendar-parser';

export async function rememberCalendarMatch(
  db: D1Database,
  userId: string,
  title: string,
  projectId: string,
  taskId: string | null
): Promise<void> {
  const clean = title.trim();
  if (!clean || !projectId) return;
  const now = new Date().toISOString();
  const exactKey = calendarExactTitleKey(clean);
  if (exactKey) {
    await upsertRule(db, userId, 'exact_title', exactKey, projectId, taskId, now);
  }
  const prefixKey = calendarPrefixKey(clean);
  if (prefixKey) {
    await upsertRule(db, userId, 'prefix', prefixKey, projectId, null, now);
  }
}

async function upsertRule(
  db: D1Database,
  userId: string,
  patternType: 'exact_title' | 'prefix',
  patternKey: string,
  projectId: string,
  taskId: string | null,
  now: string
) {
  await db
    .prepare(
      'INSERT INTO calendar_match_rules (id, user_id, pattern_type, pattern_key, project_id, task_id, hit_count, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT(user_id, pattern_type, pattern_key) DO UPDATE SET project_id = excluded.project_id, task_id = excluded.task_id, hit_count = calendar_match_rules.hit_count + 1, updated_at = excluded.updated_at'
    )
    .bind(
      'cmr-' + crypto.randomUUID(),
      userId,
      patternType,
      patternKey,
      projectId,
      taskId,
      now
    )
    .run();
}

export async function loadLearnedRules(db: D1Database, userId: string) {
  const rows =
    (
      await db
        .prepare(
          'SELECT pattern_type, pattern_key, project_id, task_id FROM calendar_match_rules WHERE user_id = ?'
        )
        .bind(userId)
        .all<{
          pattern_type: 'exact_title' | 'prefix';
          pattern_key: string;
          project_id: string;
          task_id: string | null;
        }>()
    ).results || [];
  return rows.map((r) => ({
    patternType: r.pattern_type,
    patternKey: r.pattern_key,
    projectId: r.project_id,
    taskId: r.task_id,
  }));
}

// Builds learned-rule writes for the same batch as a new time entry.
export function rememberEntryMatchStatements(
  db: D1Database,
  userId: string,
  title: string,
  projectId: string,
  entryId: string
): D1PreparedStatement[] {
  const clean = title.trim();
  if (!clean || !projectId) return [];
  const now = new Date().toISOString();
  const rules: Array<{ type: 'exact_title' | 'prefix'; key: string }> = [];
  const exactKey = calendarExactTitleKey(clean);
  if (exactKey) rules.push({ type: 'exact_title', key: exactKey });
  const prefixKey = calendarPrefixKey(clean);
  if (prefixKey) rules.push({ type: 'prefix', key: prefixKey });
  return rules.map((rule) =>
    db
      .prepare(
        `INSERT INTO calendar_match_rules (id, user_id, pattern_type, pattern_key, project_id, task_id, hit_count, updated_at)
         SELECT ?, ?, ?, ?, ?, ${rule.type === 'exact_title' ? 'task_id' : 'NULL'}, 1, ?
         FROM time_entries WHERE id = ?
         ON CONFLICT(user_id, pattern_type, pattern_key) DO UPDATE SET
           project_id = excluded.project_id, task_id = excluded.task_id,
           hit_count = calendar_match_rules.hit_count + 1, updated_at = excluded.updated_at`
      )
      .bind('cmr-' + crypto.randomUUID(), userId, rule.type, rule.key, projectId, now, entryId)
  );
}
