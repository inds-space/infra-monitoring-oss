-- Disabled example monitors and notification rules.
INSERT INTO components
  (id,name,public_name,public_slug,public_group,public,sort_order,created_at,updated_at)
VALUES
  ('component:cloudflare-dns','Cloudflare DNS','Cloudflare DNS','cloudflare-dns','External services',1,50,1787414400000,1787414400000)
ON CONFLICT(id) DO UPDATE SET
  name=excluded.name,
  public_name=excluded.public_name,
  public_slug=excluded.public_slug,
  public_group=excluded.public_group,
  public=excluded.public,
  sort_order=excluded.sort_order,
  updated_at=excluded.updated_at;

INSERT INTO monitors
  (id,component_id,name,kind,target,port,enabled,severity,failure_threshold,recovery_threshold,public,public_name,config_json,created_at,updated_at)
VALUES
  ('cloudflare-dns','component:cloudflare-dns','Cloudflare DNS HTTP','http','https://1.1.1.1/cdn-cgi/trace',NULL,0,'critical',3,1,1,'Cloudflare DNS','{"timeout_ms":5000,"body_contains":"ip="}',1787414400000,1787414400000),
  -- Real DNS/UDP query for one.one.one.one A, run from the AWS Lambda. Workers
  -- cannot open sockets to Cloudflare-owned addresses, so this must not be a tcp
  -- monitor. payload_base64 is the query; expected_response_base64 is the
  -- transaction id 0x1a2b plus response flags 0x8180 (QR, RD, RA, NOERROR).
  ('cloudflare-dns-udp','component:cloudflare-dns','Cloudflare DNS query','udp','1.1.1.1',53,0,'critical',3,1,0,NULL,'{"timeout_ms":3000,"address_family":"ipv4","payload_base64":"GisBAAABAAAAAAAAA29uZQNvbmUDb25lA29uZQAAAQAB","expected_response_base64":"GiuBgA=="}',1787414400000,1787414400000)
ON CONFLICT(id) DO UPDATE SET
  component_id=excluded.component_id,
  name=excluded.name,
  kind=excluded.kind,
  target=excluded.target,
  port=excluded.port,
  enabled=excluded.enabled,
  severity=excluded.severity,
  failure_threshold=excluded.failure_threshold,
  recovery_threshold=excluded.recovery_threshold,
  public=excluded.public,
  public_name=excluded.public_name,
  config_json=excluded.config_json,
  updated_at=excluded.updated_at;

INSERT OR IGNORE INTO notification_rules
  (id,channel,minimum_severity,enabled,config_json,created_at,updated_at)
VALUES
  ('discord-default','discord','info',0,'{}',1787414400000,1787414400000),
  ('messenger-critical','messenger','critical',0,'{}',1787414400000,1787414400000);
