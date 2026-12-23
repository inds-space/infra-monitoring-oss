PRAGMA foreign_keys = ON;

CREATE TABLE components (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  public_name TEXT,
  public_slug TEXT UNIQUE,
  public_group TEXT,
  public_description TEXT,
  public INTEGER NOT NULL DEFAULT 0 CHECK (public IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE monitors (
  id TEXT PRIMARY KEY,
  component_id TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('http','tcp','udp','presence')),
  target TEXT,
  port INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  severity TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('info','warning','critical')),
  failure_threshold INTEGER NOT NULL DEFAULT 3 CHECK (failure_threshold >= 3),
  recovery_threshold INTEGER NOT NULL DEFAULT 1 CHECK (recovery_threshold >= 1),
  public INTEGER NOT NULL DEFAULT 0 CHECK (public IN (0,1)),
  public_name TEXT,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (component_id) REFERENCES components(id) ON DELETE SET NULL
);

CREATE TABLE agent_credentials (
  monitor_id TEXT PRIMARY KEY,
  token_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
);

CREATE TABLE monitor_state (
  monitor_id TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'UP' CHECK (state IN ('UP','SUSPECT','DOWN','RECOVERING','UNKNOWN')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  consecutive_successes INTEGER NOT NULL DEFAULT 0,
  last_change_at INTEGER,
  last_check_at INTEGER,
  last_success_at INTEGER,
  last_failure_at INTEGER,
  latency_ms REAL,
  detail TEXT,
  current_incident_id TEXT,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
);

CREATE TABLE latest_results (
  monitor_id TEXT PRIMARY KEY,
  occurrence_key TEXT,
  checked_at INTEGER NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0,1)),
  trustworthy INTEGER NOT NULL DEFAULT 1 CHECK (trustworthy IN (0,1)),
  latency_ms REAL,
  detail TEXT,
  result_json TEXT NOT NULL DEFAULT '{}',
  FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
);

CREATE TABLE uptime_daily (
  monitor_id TEXT NOT NULL,
  day TEXT NOT NULL,
  total_checks INTEGER NOT NULL DEFAULT 0,
  successful_checks INTEGER NOT NULL DEFAULT 0,
  failed_checks INTEGER NOT NULL DEFAULT 0,
  latency_total_ms REAL NOT NULL DEFAULT 0,
  latency_samples INTEGER NOT NULL DEFAULT 0,
  last_checked_at INTEGER NOT NULL,
  PRIMARY KEY (monitor_id, day),
  FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
);

CREATE TABLE latency_samples (
  monitor_id TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  latency_ms REAL NOT NULL,
  PRIMARY KEY (monitor_id, checked_at),
  FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
);

CREATE TABLE announcements (
  id TEXT PRIMARY KEY,
  title TEXT,
  body TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  published INTEGER NOT NULL DEFAULT 1 CHECK (published IN (0,1)),
  created_at INTEGER NOT NULL,
  created_by TEXT
);

CREATE TABLE incidents (
  id TEXT PRIMARY KEY,
  monitor_id TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  status TEXT NOT NULL CHECK (status IN ('open','acknowledged','resolved')),
  opened_at INTEGER NOT NULL,
  acknowledged_at INTEGER,
  acknowledged_by TEXT,
  resolved_at INTEGER,
  summary TEXT,
  last_notification_at INTEGER,
  FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
);

CREATE TABLE incident_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
);

CREATE TABLE maintenance_windows (
  id TEXT PRIMARY KEY,
  monitor_id TEXT,
  component_id TEXT,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT,
  FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE,
  FOREIGN KEY (component_id) REFERENCES components(id) ON DELETE CASCADE
);

CREATE TABLE notification_rules (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('discord','messenger')),
  minimum_severity TEXT NOT NULL DEFAULT 'warning' CHECK (minimum_severity IN ('info','warning','critical')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE notification_deliveries (
  incident_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  channel TEXT NOT NULL,
  delivered_at INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  PRIMARY KEY (incident_id, event_type, channel),
  FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
);

CREATE TABLE notification_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  channel TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0,1)),
  response_status INTEGER,
  error TEXT,
  FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
);

CREATE INDEX idx_incidents_status ON incidents(status, opened_at DESC);
CREATE INDEX idx_monitor_state_state ON monitor_state(state);
CREATE INDEX idx_maintenance_active ON maintenance_windows(starts_at, ends_at);
CREATE INDEX idx_uptime_daily_day ON uptime_daily(day, monitor_id);
CREATE INDEX idx_latency_samples_time ON latency_samples(checked_at);
CREATE INDEX idx_announcements_window ON announcements(published, starts_at);
CREATE UNIQUE INDEX incidents_one_open_per_monitor ON incidents(monitor_id) WHERE status IN ('open','acknowledged');
