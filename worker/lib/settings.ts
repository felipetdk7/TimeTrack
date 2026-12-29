import type { D1Database } from '@cloudflare/workers-types';

export async function getSettings(db: D1Database): Promise<{
  lockDays: number;
  companyDomain: string;
  weeklyGoalHours: number;
}> {
  const rows = await db
    .prepare('SELECT key, value FROM app_settings')
    .all<{ key: string; value: string }>();
  const map = new Map((rows.results || []).map((r) => [r.key, r.value]));
  return {
    lockDays: parseInt(map.get('lockDays') || '5', 10) || 5,
    companyDomain: map.get('allowedDomain') || '',
    weeklyGoalHours: map.has('weeklyGoalHours') && Number.isFinite(Number(map.get('weeklyGoalHours')))
      ? Number(map.get('weeklyGoalHours'))
      : 43,
  };
}

export async function setSetting(
  db: D1Database,
  key: string,
  value: string
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    )
    .bind(key, value)
    .run();
}