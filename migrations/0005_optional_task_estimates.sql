-- Additive: tasks.estimated_hours is NOT NULL, and rebuilding tasks would touch
-- existing time entries and cascade to dependent rows. Keep existing rows as-is.
-- unestimated = 1 marks a new task without an estimate; the API returns NULL.
ALTER TABLE tasks ADD COLUMN unestimated INTEGER NOT NULL DEFAULT 0
  CHECK (unestimated IN (0, 1));

ALTER TABLE tasks ADD COLUMN estimate_value REAL
  GENERATED ALWAYS AS (CASE WHEN unestimated = 1 THEN NULL ELSE estimated_hours END) VIRTUAL;
