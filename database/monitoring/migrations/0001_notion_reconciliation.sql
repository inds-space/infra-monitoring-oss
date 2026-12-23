PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS components (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  public_name TEXT,
  public_slug TEXT UNIQUE,
  public_group TEXT,
  public INTEGER NOT NULL DEFAULT 0 CHECK (public IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE monitors ADD COLUMN component_id TEXT REFERENCES components(id) ON DELETE SET NULL;

INSERT OR IGNORE INTO components (id,name,public_name,public_slug,public_group,public,sort_order,created_at,updated_at)
SELECT 'component:' || id,name,COALESCE(public_name,name),
       lower(replace(replace(replace(COALESCE(public_name,name),' ','-'),'''',''),'/','-')),
       COALESCE(json_extract(config_json,'$.public_group'),'Services'),public,0,created_at,updated_at
FROM monitors;
UPDATE monitors SET component_id='component:' || id WHERE component_id IS NULL;

-- D1 keeps foreign-key actions enabled while applying a migration file. Snapshot
-- every dependent table so the monitor/incident constraint rebuilds cannot cascade
-- away operational history.
CREATE TABLE _migrate_agent_credentials AS SELECT * FROM agent_credentials;
CREATE TABLE _migrate_incident_events AS SELECT * FROM incident_events;
CREATE TABLE _migrate_incidents AS SELECT * FROM incidents;
CREATE TABLE _migrate_latest_results AS SELECT * FROM latest_results;
CREATE TABLE _migrate_maintenance_windows AS SELECT * FROM maintenance_windows;
CREATE TABLE _migrate_monitor_state AS SELECT * FROM monitor_state;
CREATE TABLE _migrate_notification_state AS SELECT * FROM notification_state;
CREATE TABLE _migrate_probe_occurrences AS SELECT * FROM probe_occurrences;

CREATE TABLE monitors_new (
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
INSERT INTO monitors_new
SELECT id,component_id,name,kind,target,port,enabled,severity,MAX(3,failure_threshold),recovery_threshold,public,public_name,config_json,created_at,updated_at FROM monitors;
DROP TABLE monitors;
ALTER TABLE monitors_new RENAME TO monitors;

INSERT INTO agent_credentials SELECT * FROM _migrate_agent_credentials;
INSERT INTO latest_results SELECT * FROM _migrate_latest_results;
INSERT INTO maintenance_windows SELECT * FROM _migrate_maintenance_windows;
INSERT INTO monitor_state SELECT * FROM _migrate_monitor_state;

ALTER TABLE monitor_state RENAME TO monitor_state_legacy;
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
INSERT INTO monitor_state (monitor_id,state,consecutive_failures,consecutive_successes,last_change_at,last_check_at,last_success_at,last_failure_at,latency_ms,detail,updated_at)
SELECT monitor_id,state,consecutive_failures,consecutive_successes,last_change_at,last_check_at,last_success_at,last_failure_at,latency_ms,detail,updated_at FROM monitor_state_legacy;
DROP TABLE monitor_state_legacy;

ALTER TABLE latest_results ADD COLUMN trustworthy INTEGER NOT NULL DEFAULT 1 CHECK (trustworthy IN (0,1));

CREATE TABLE IF NOT EXISTS uptime_daily (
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

CREATE TABLE incidents_new (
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
INSERT INTO incidents_new
  (id,monitor_id,severity,status,opened_at,acknowledged_at,resolved_at,summary,last_notification_at)
SELECT id,monitor_id,severity,status,opened_at,acknowledged_at,resolved_at,summary,last_notification_at FROM _migrate_incidents;
DROP TABLE incidents;
ALTER TABLE incidents_new RENAME TO incidents;

INSERT INTO incident_events (id,incident_id,event_type,created_at,data_json)
SELECT id,incident_id,event_type,created_at,data_json FROM _migrate_incident_events;
INSERT INTO notification_state
SELECT * FROM _migrate_notification_state;
INSERT INTO probe_occurrences
SELECT * FROM _migrate_probe_occurrences;

ALTER TABLE maintenance_windows ADD COLUMN component_id TEXT REFERENCES components(id) ON DELETE CASCADE;
ALTER TABLE maintenance_windows ADD COLUMN created_by TEXT;

CREATE TABLE IF NOT EXISTS notification_rules (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('discord','messenger')),
  minimum_severity TEXT NOT NULL DEFAULT 'warning' CHECK (minimum_severity IN ('info','warning','critical')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notification_deliveries (
  incident_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  channel TEXT NOT NULL,
  delivered_at INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  PRIMARY KEY (incident_id, event_type, channel),
  FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS notification_attempts (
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

INSERT OR IGNORE INTO notification_deliveries
  (incident_id,event_type,channel,delivered_at,attempt_count,last_error)
SELECT incident_id,'legacy',channel,last_sent_at,attempt_count,last_error FROM notification_state;

DROP TABLE notification_state;
DROP TABLE probe_occurrences;

DROP TABLE _migrate_agent_credentials;
DROP TABLE _migrate_incident_events;
DROP TABLE _migrate_incidents;
DROP TABLE _migrate_latest_results;
DROP TABLE _migrate_maintenance_windows;
DROP TABLE _migrate_monitor_state;
DROP TABLE _migrate_notification_state;
DROP TABLE _migrate_probe_occurrences;

CREATE INDEX IF NOT EXISTS idx_maintenance_active ON maintenance_windows(starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_uptime_daily_day ON uptime_daily(day, monitor_id);

PRAGMA foreign_keys = ON;
