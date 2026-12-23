PRAGMA foreign_key_check;
INSERT INTO monitors (id,component_id,name,kind,enabled,severity,failure_threshold,recovery_threshold,public,config_json,created_at,updated_at)
VALUES ('info-test',NULL,'Info','http',0,'info',3,1,0,'{}',2,2);
INSERT INTO incidents (id,monitor_id,severity,status,opened_at,summary)
VALUES ('info-inc','info-test','info','open',2,'info');
SELECT
  (SELECT COUNT(*) FROM monitors WHERE id='example-web') monitors,
  (SELECT COUNT(*) FROM incidents WHERE id='inc') incidents,
  (SELECT COUNT(*) FROM notification_deliveries WHERE incident_id='inc') deliveries,
  (SELECT COUNT(*) FROM sqlite_master WHERE name='probe_occurrences') probe_table;
