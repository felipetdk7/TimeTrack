-- Additive: weekly goal and automatic assignment for future completed time entries.
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('weeklyGoalHours', '43');

CREATE TRIGGER IF NOT EXISTS task_auto_assign_on_entry_insert
AFTER INSERT ON time_entries
WHEN NEW.is_running = 0 AND COALESCE(NEW.duration_seconds, 0) > 0
BEGIN
  UPDATE tasks SET assignee_id = NEW.user_id
  WHERE id = NEW.task_id AND (assignee_id IS NULL OR assignee_id = '');
END;

CREATE TRIGGER IF NOT EXISTS task_auto_assign_on_timer_stop
AFTER UPDATE OF is_running ON time_entries
WHEN OLD.is_running = 1 AND NEW.is_running = 0 AND COALESCE(NEW.duration_seconds, 0) > 0
BEGIN
  UPDATE tasks SET assignee_id = NEW.user_id
  WHERE id = NEW.task_id AND (assignee_id IS NULL OR assignee_id = '');
END;

CREATE TRIGGER IF NOT EXISTS task_auto_assign_on_entry_task_change
AFTER UPDATE OF task_id ON time_entries
WHEN OLD.task_id != NEW.task_id AND NEW.is_running = 0 AND COALESCE(NEW.duration_seconds, 0) > 0
BEGIN
  UPDATE tasks SET assignee_id = NEW.user_id
  WHERE id = NEW.task_id AND (assignee_id IS NULL OR assignee_id = '');
END;
