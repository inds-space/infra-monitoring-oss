CREATE TABLE schedules (
  id TEXT PRIMARY KEY,
  monitor_id TEXT NOT NULL,
  protocol_route TEXT NOT NULL CHECK (protocol_route IN ('http','tcp','udp')),
  interval_seconds INTEGER NOT NULL CHECK (interval_seconds BETWEEN 30 AND 300 AND interval_seconds % 30 = 0),
  anchor_at INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_schedules_enabled ON schedules(enabled, anchor_at);
