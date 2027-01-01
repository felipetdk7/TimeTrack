-- Additive: admin client-prefix rules and user "contains" rules for Calendar matching.
-- Both tables start empty; nothing is seeded.
CREATE TABLE IF NOT EXISTS calendar_admin_prefix_rules (
  id TEXT PRIMARY KEY NOT NULL,
  prefix TEXT NOT NULL,
  prefix_key TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects(id),
  task_id TEXT REFERENCES tasks(id),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- SQLite cannot extend the CHECK on calendar_match_rules.pattern_type without
-- rebuilding that table, so explicit "si el título contiene X" user rules live here.
CREATE TABLE IF NOT EXISTS calendar_user_contains_rules (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  pattern_key TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  task_id TEXT REFERENCES tasks(id),
  hit_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, pattern_key)
);

CREATE INDEX IF NOT EXISTS idx_calendar_user_contains_rules_user
  ON calendar_user_contains_rules(user_id);
