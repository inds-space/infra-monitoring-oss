-- Response-time charts need individual check latencies, not the daily means in
-- uptime_daily: a 24-hour line at one point per check is what a status page
-- actually shows. Rows are pruned to a rolling 25 hours by the coordinator
-- alarm, so this table stays bounded regardless of how many monitors run.
CREATE TABLE IF NOT EXISTS latency_samples (
  monitor_id TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  latency_ms REAL NOT NULL,
  PRIMARY KEY (monitor_id, checked_at),
  FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_latency_samples_time ON latency_samples(checked_at);

-- Operator-authored banner shown above the component list, independent of the
-- incident lifecycle.
CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title TEXT,
  body TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  published INTEGER NOT NULL DEFAULT 1 CHECK (published IN (0,1)),
  created_at INTEGER NOT NULL,
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_announcements_window ON announcements(published, starts_at);
