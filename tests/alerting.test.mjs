import test from "node:test";
import assert from "node:assert/strict";

import { createInstallation } from "./helpers/runtime.mjs";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const texts = (installation) => installation.messages.filter(({ status }) => status < 300).map(({ body }) => body.content);

test("a slow monitor does not stop other monitors from being checked", async (context) => {
  const installation = createInstallation(context);
  const start = installation.now();
  installation.probe("slow", () => ({ ok: false, takes: 8 * SECOND }));
  await installation.addMonitor("slow", "http", { anchor: start + 30 * SECOND });
  await installation.addMonitor("fast", "http", { anchor: start + 35 * SECOND });
  await installation.advance(10 * MINUTE);

  for (const id of ["slow", "fast"]) {
    const slots = installation.checks.filter((check) => check.monitor_id === id).map((check) => check.due_at);
    assert.ok(slots.length >= 19, `${id} ran ${slots.length} times`);
    slots.slice(1).forEach((slot, index) => assert.equal(slot - slots[index], 30 * SECOND, `${id} skipped a slot`));
  }
});

test("a delayed alarm runs each check once instead of catching up", async (context) => {
  const installation = createInstallation(context);
  const start = installation.now();
  let stalled = false;
  installation.probe("stall", () => {
    const takes = stalled ? 0 : 5 * MINUTE;
    stalled = true;
    return { takes };
  });
  await installation.addMonitor("stall", "http", { anchor: start + 30 * SECOND });
  await installation.addMonitor("web", "http", { anchor: start + 40 * SECOND });
  await installation.advance(5 * MINUTE + 35 * SECOND);
  assert.equal(installation.checks.filter((check) => check.monitor_id === "web").length, 1);
});

test("a heartbeat arriving just before a late alarm does not skip the check", async (context) => {
  const installation = createInstallation(context);
  const start = installation.now();
  await installation.addMonitor("laptop", "presence");
  await installation.addMonitor("web", "http", { anchor: start + 30 * SECOND });
  const agent = await installation.connect("laptop");
  const due = installation.storage.alarm;
  installation.storage.alarm = null;
  await installation.advance(30 * SECOND + 10);
  await agent.heartbeat();
  assert.equal(installation.storage.alarm, due);
});

for (const [name, code] of [["shuts down cleanly", 1000], ["drops its connection", 1006]]) {
  test(`a device that ${name} is reported down, with nothing else monitored`, async (context) => {
    const installation = createInstallation(context);
    await installation.addMonitor("laptop", "presence");
    const agent = await installation.connect("laptop");
    await agent.close(code);
    await installation.advance(HOUR);
    assert.equal(await installation.state("laptop"), "DOWN");
    assert.deepEqual(texts(installation), [
      `🚨 laptop is DOWN\nagent did not reconnect before deadline`,
    ]);

    await installation.connect("laptop");
    await installation.advance(10 * SECOND);
    assert.equal(await installation.state("laptop"), "UP");
    assert.equal(texts(installation).at(-1), "✅ RECOVERED: laptop");
    assert.equal(texts(installation).length, 2);
  });
}

test("a connected device that stops sending heartbeats is reported down", async (context) => {
  const installation = createInstallation(context);
  await installation.addMonitor("laptop", "presence");
  await installation.connect("laptop");
  await installation.advance(HOUR);
  assert.equal(await installation.state("laptop"), "DOWN");
  assert.equal(texts(installation).length, 1);
});

test("a device that reconnects quickly alerts nobody", async (context) => {
  const installation = createInstallation(context);
  await installation.addMonitor("laptop", "presence");
  await (await installation.connect("laptop")).close(1006);
  await installation.advance(30 * SECOND);
  const agent = await installation.connect("laptop");
  for (let beat = 0; beat < 60; beat += 1) {
    await installation.advance(10 * SECOND);
    await agent.heartbeat();
  }
  assert.equal(await installation.state("laptop"), "UP");
  assert.deepEqual(installation.messages, []);
});

test("a device lost during maintenance is reported once the window ends", async (context) => {
  const installation = createInstallation(context);
  await installation.addMonitor("laptop", "presence");
  await installation.db.prepare(
    "INSERT INTO maintenance_windows (id,monitor_id,starts_at,ends_at,created_at) VALUES ('m','laptop',?,?,0)",
  ).bind(installation.now(), installation.now() + HOUR).run();
  await (await installation.connect("laptop")).close();
  await installation.advance(HOUR - SECOND);
  assert.deepEqual(installation.messages, []);
  await installation.advance(10 * MINUTE);
  assert.equal(texts(installation).length, 1);
});

test("an outage alert is retried until Discord accepts it, then sent once", async (context) => {
  const start = Date.UTC(2026, 0, 1);
  const installation = createInstallation(context, { start, webhook: ({ at }) => at < start + 20 * MINUTE ? 503 : 204 });
  let healthy = false;
  installation.probe("web", () => ({ ok: healthy }));
  await installation.addMonitor("web", "http", { anchor: start + 30 * SECOND });
  await installation.advance(2 * HOUR);
  const failures = installation.messages.filter(({ status }) => status === 503);
  assert.ok(failures.length >= 3 && failures.length <= 8, `${failures.length} failed attempts`);
  assert.equal(texts(installation).length, 1);
  assert.match(texts(installation)[0], /web is DOWN/);

  healthy = true;
  await installation.advance(HOUR);
  assert.deepEqual(texts(installation).slice(1), ["✅ RECOVERED: web"]);
});

test("a recovery reports the outage when its alert never got through", async (context) => {
  const start = Date.UTC(2026, 0, 1);
  const installation = createInstallation(context, { start, webhook: ({ at }) => at < start + 30 * MINUTE ? 503 : 204 });
  installation.probe("web", (at) => ({ ok: at >= start + 10 * MINUTE }));
  await installation.addMonitor("web", "http", { anchor: start + 30 * SECOND });
  await installation.advance(2 * HOUR);
  assert.equal(texts(installation).length, 1);
  assert.match(texts(installation)[0], /RECOVERED: web\nIt was down for about 9 min\. The outage alert could not be delivered\./);
});

test("an outage that ends inside the confirmation window alerts nobody", async (context) => {
  const installation = createInstallation(context);
  const start = installation.now();
  installation.probe("web", (at) => ({ ok: at >= start + 2 * MINUTE }));
  await installation.addMonitor("web", "http", { anchor: start + 30 * SECOND });
  await installation.advance(HOUR);
  const incident = await installation.db.prepare("SELECT status FROM incidents").first();
  assert.equal(incident?.status, "resolved");
  assert.deepEqual(installation.messages, []);
});

test("disabled channels and missing endpoints do not hold up other alerts", async (context) => {
  const installation = createInstallation(context);
  const start = installation.now();
  // Below Discord's default minimum severity, so never sent.
  for (let index = 0; index < 25; index += 1) {
    installation.probe(`info-${index}`, () => ({ ok: false }));
    await installation.addMonitor(`info-${index}`, "http", { severity: "info", anchor: start + 30 * SECOND });
  }
  installation.probe("web", () => ({ ok: false }));
  await installation.addMonitor("web", "http", { anchor: start + 60 * SECOND });
  await installation.advance(10 * MINUTE);
  assert.equal(texts(installation).length, 1);
  assert.match(texts(installation)[0], /web is DOWN/);
});
