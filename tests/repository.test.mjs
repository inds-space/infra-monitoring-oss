import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("repository preserves the authoritative scheduling and storage boundaries", async () => {
  const [scheduling, monitoring, coordinator, aws] = await Promise.all([
    read("database/monitoring-scheduling/schema.sql"),
    read("database/monitoring/schema.sql"),
    read("workers/monitoring-coordinator/src/index.mjs"),
    read("aws/udp-monitoring/template.json"),
  ]);
  assert.match(scheduling, /anchor_at/);
  assert.doesNotMatch(scheduling, /next_check_at/i);
  assert.doesNotMatch(monitoring, /probe_occurrences/i);
  assert.match(monitoring, /'UNKNOWN'/);
  for (const table of ["uptime_daily", "incidents", "maintenance_windows", "notification_deliveries"])
    assert.match(monitoring, new RegExp(`CREATE TABLE ${table}`));
  assert.match(coordinator, /setAlarm/);
  assert.match(coordinator, /Math\.min\(Number\(await this\.ctx\.storage\.get\("alarm_target"\) \|\| firedAt\), firedAt\)/);
  assert.match(coordinator, /const connected = new Map\(\)/);
  assert.match(coordinator, /Math\.max\(\.\.\.connections\.map\(\(\{ attachment \}\) => Number\(attachment\.deadline_at \|\| 0\)\)\)/);
  assert.match(coordinator, /if \(!deadline \|\| deadline > timestamp\) continue/);
  assert.doesNotMatch(coordinator, /Number\(attachment\.deadline_at \|\| 0\) <= target/);
  assert.match(coordinator, /heartbeat_ack/);
  assert.doesNotMatch(aws, /EventBridge|AWS::Scheduler|AWS::SQS/);
});

test("public, private, and admin surfaces and example monitors are represented", async () => {
  const [wrangler, status, seed, nix] = await Promise.all([
    read("workers/status-monitoring/wrangler.jsonc"),
    read("workers/status-monitoring/src/index.mjs"),
    read("database/monitoring/seed.sql"),
    read("agent/install/monitor-agent.nix"),
  ]);
  for (const host of ["new.status.example.com", "monitoring.example.com", "dash.monitoring.example.com"])
    assert.match(wrangler, new RegExp(host.replaceAll(".", "\\.")));
  assert.doesNotMatch(wrangler, /"pattern": "status\.example\.com"/);
  assert.match(status, /Cf-Access-Jwt-Assertion/);
  assert.match(status, /MESSENGER_CALLBACK_SECRET/);
  assert.ok(status.includes("allowed_mentions: { parse: [] }"));
  assert.match(status, /WHERE c\.public=1/);
  assert.match(seed, /'discord-default','discord','info'/);
  assert.match(nix, /EnvironmentFile/);
});

test("no probe routes a Cloudflare-owned address through a Worker socket", async () => {
  const [seed, schedules] = await Promise.all([
    read("database/monitoring/seed.sql"),
    read("database/monitoring-scheduling/seed.sql"),
  ]);

  // Display names contain escaped quotes, so read each row positionally rather
  // than by counting single-quoted fields.
  const kinds = new Map();
  for (const line of seed.split("\n")) {
    const id = line.match(/^ {2}\('([a-z0-9:_-]+)',/)?.[1];
    const probe = line.match(/,'(http|tcp|udp|presence)',(?:NULL|'([^']*)'),/);
    if (!id || !probe) continue;
    const [, kind, target = ""] = probe;
    kinds.set(id, kind);
    // Workers refuse connect() to Cloudflare-owned addresses, so a tcp monitor
    // aimed at one can never pass. 1.1.1.1 may only be probed over udp, which
    // the AWS Lambda executes.
    if (/(^|\/\/)1\.1\.1\.1(\/|:|$)/.test(target)) {
      assert.notEqual(kind, "tcp", `${id} must not open a Worker socket to 1.1.1.1`);
    }
  }
  assert.ok(kinds.size === 2, "monitor rows should parse");
  assert.equal(kinds.get("cloudflare-dns-udp"), "udp");
  assert.match(seed, /"payload_base64":"GisBAAABAAAAAAAAA29uZQNvbmUDb25lA29uZQAAAQAB"/);
  assert.doesNotMatch(seed, /cloudflare-dns-tcp/);
  assert.doesNotMatch(schedules, /cloudflare-dns-tcp/);

  // The two databases have no foreign key between them, so a schedule pointing
  // at a monitor the seed never creates would silently dispatch forever, and a
  // route that disagrees with the monitor kind is rejected at dispatch time.
  for (const [, monitorId, route] of schedules.matchAll(/^ {2}\('schedule:[a-z0-9:_-]+','([a-z0-9:_-]+)','(http|tcp|udp)'/gm)) {
    assert.ok(kinds.has(monitorId), `schedule targets unknown monitor ${monitorId}`);
    assert.equal(kinds.get(monitorId), route, `${monitorId} route must match its kind`);
  }
});

test("outage pages are held for a confirmation window, not sent inline", async () => {
  const [status, coordinator] = await Promise.all([
    read("workers/status-monitoring/src/index.mjs"),
    read("workers/monitoring-coordinator/src/index.mjs"),
  ]);

  // A flap that resolves inside the window must reach nobody, so the DOWN path
  // may not notify directly and the release query may only pick up incidents
  // that are still unresolved and older than the window.
  assert.doesNotMatch(status, /notifyTransition\(env, incident, monitor, "opened"\)/);
  assert.match(status, /NOTIFY_CONFIRMATION_MS = 60_000/);
  assert.match(status, /status IN \('open','acknowledged'\) AND i\.opened_at<=\?/);
  // Recovery must never be announced for an outage that was never announced.
  assert.match(status, /eventType === "resolved" && !\(await openedWasDelivered/);
  assert.match(status, /async flushNotifications\(\)/);
  assert.match(coordinator, /STATUS_MONITORING\.flushNotifications\(\)/);

  // Presence deadlines must be judged before probe dispatch blocks the object.
  const evaluateAt = coordinator.indexOf("await this.evaluatePresence(firedAt)");
  const dispatchAt = coordinator.indexOf("due.map((schedule) => this.dispatchSchedule");
  assert.ok(evaluateAt > 0 && dispatchAt > 0, "alarm should evaluate presence and dispatch");
  assert.ok(evaluateAt < dispatchAt, "presence must be evaluated before dispatch blocks the object");
  assert.doesNotMatch(coordinator, /presence_timeout_seconds \|\| 20\)/);
});

test("the Windows agent installer avoids native sc.exe create argument parsing", async () => {
  const [installer, release] = await Promise.all([
    read("agent/install/install.ps1"),
    read(".github/workflows/release.yml"),
  ]);
  assert.match(installer, /New-Service/);
  assert.doesNotMatch(installer, /sc\.exe create/);
  assert.match(release, /target-feature=\+crt-static/);
  assert.match(release, /VCRUNTIME\|MSVCP/);
});
