-- Additive: batch ids for undoing "Confirmar día/semana", and decisions on possible previous records.
ALTER TABLE time_entries ADD COLUMN confirm_batch_id TEXT;
CREATE INDEX IF NOT EXISTS idx_time_entries_confirm_batch ON time_entries(confirm_batch_id);

CREATE TABLE IF NOT EXISTS calendar_confirm_batches (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_calendar_confirm_batches_user ON calendar_confirm_batches(user_id, created_at);

-- decision 'register': the user said the possible previous entry is not this event.
-- decision 'linked': the user said it is this event; the entry was linked to it.
CREATE TABLE IF NOT EXISTS calendar_legacy_decisions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  calendar_event_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('register', 'linked')),
  decided_at TEXT NOT NULL,
  PRIMARY KEY (user_id, calendar_event_id)
);
