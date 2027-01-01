-- Per-user order of Kanban cards.
CREATE TABLE IF NOT EXISTS user_task_order (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  position REAL NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, task_id)
);

CREATE INDEX IF NOT EXISTS idx_user_task_order_task
  ON user_task_order(task_id);

-- Archived tasks are hidden; if restored later they appear as new cards at the end.
CREATE TRIGGER IF NOT EXISTS user_task_order_on_archive
AFTER UPDATE OF active ON tasks
WHEN NEW.active = 0
BEGIN
  DELETE FROM user_task_order WHERE task_id = NEW.id;
END;
