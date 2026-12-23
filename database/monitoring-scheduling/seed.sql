-- Disabled example monitors and notification rules.
INSERT INTO schedules
  (id,monitor_id,protocol_route,interval_seconds,anchor_at,enabled,created_at,updated_at)
VALUES
  ('schedule:cloudflare-dns','cloudflare-dns','http',30,1787414400000,0,1787414400000,1787414400000),
  ('schedule:cloudflare-dns-udp','cloudflare-dns-udp','udp',30,1787414400000,0,1787414400000,1787414400000)
ON CONFLICT(id) DO UPDATE SET
  monitor_id=excluded.monitor_id,
  protocol_route=excluded.protocol_route,
  interval_seconds=excluded.interval_seconds,
  anchor_at=excluded.anchor_at,
  enabled=excluded.enabled,
  updated_at=excluded.updated_at;
