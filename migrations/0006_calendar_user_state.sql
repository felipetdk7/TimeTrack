-- Per-user discarded Calendar events and the last successful web sync.
CREATE TABLE calendar_discarded_events (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  calendar_event_id TEXT NOT NULL,
  discarded_at TEXT NOT NULL,
  PRIMARY KEY (user_id, calendar_event_id)
);

CREATE TABLE calendar_sync_state (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_synced_at TEXT NOT NULL,
  events_json TEXT NOT NULL DEFAULT '[]'
);
