-- Additive: in-app requests for temporary, per-user access to closed periods.
CREATE TABLE IF NOT EXISTS period_unlock_requests (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT,
  admin_note TEXT NOT NULL DEFAULT '',
  expires_at INTEGER,
  CHECK (start_date <= end_date),
  CHECK (status != 'approved' OR expires_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_period_unlock_requests_user
  ON period_unlock_requests(user_id, status);
CREATE INDEX IF NOT EXISTS idx_period_unlock_requests_status
  ON period_unlock_requests(status, created_at);
