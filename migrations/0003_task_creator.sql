-- Record who created each task so creators can update its status.
ALTER TABLE tasks ADD COLUMN created_by TEXT REFERENCES users(id) ON DELETE SET NULL;
