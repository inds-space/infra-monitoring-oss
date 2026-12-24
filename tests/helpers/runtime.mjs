// Runs the coordinator and status Workers in Node against real SQLite and a
// simulated clock, so tests can cover hours of alarms without waiting.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

const STUB = "stub:cloudflare-workers";
registerHooks({
  resolve: (specifier, context, next) => specifier === "cloudflare:workers"
    ? { url: STUB, shortCircuit: true }
    : next(specifier, context),
  load: (url, context, next) => url === STUB
    ? {
      format: "module",
      shortCircuit: true,
      source: "class Base { constructor(ctx, env) { this.ctx = ctx; this.env = env; } } export { Base as DurableObject, Base as WorkerEntrypoint };",
    }
    : next(url, context),
});

const { MonitoringCoordinator } = await import("../../workers/monitoring-coordinator/src/index.mjs");
const { default: StatusMonitoring } = await import("../../workers/status-monitoring/src/index.mjs");
const { persistProbe } = await import("../../shared/contracts/index.mjs");

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

function d1(schema) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(read(schema));
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    run: async () => sqlite.prepare(sql).run(...values),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
  });
  return { prepare: (sql) => statement(sql) };
}

function durableStorage() {
  const data = new Map();
  const storage = {
    alarm: null,
    get: async (key) => structuredClone(data.get(key)),
    put: async (key, value) => {
      if (typeof key === "object") for (const [name, entry] of Object.entries(key)) data.set(name, structuredClone(entry));
      else data.set(key, structuredClone(value));
    },
    delete: async (keys) => { for (const key of [keys].flat()) data.delete(key); },
    list: async ({ prefix }) => new Map([...data].filter(([key]) => key.startsWith(prefix)).sort()),
    transaction: async (run) => run(storage),
    getAlarm: async () => storage.alarm,
    setAlarm: async (time) => { storage.alarm = Number(time); },
    deleteAlarm: async () => { storage.alarm = null; },
  };
  return storage;
}

export function createInstallation(context, { start = Date.UTC(2026, 0, 1), webhook = () => 204, statusEnv = {} } = {}) {
  let clock = start;
  context.mock.method(Date, "now", () => clock);
  const messages = [];
  context.mock.method(globalThis, "fetch", async (url, options) => {
    const status = webhook({ url, at: clock });
    messages.push({ url, at: clock, status, body: JSON.parse(options.body) });
    return new Response(null, { status });
  });

  const databases = {
    MONITORING_DB: d1("database/monitoring/schema.sql"),
    SCHEDULING_DB: d1("database/monitoring-scheduling/schema.sql"),
  };
  const sockets = new Set();
  const background = [];
  const storage = durableStorage();
  const status = new StatusMonitoring({}, { ...databases, DISCORD_WEBHOOK: "https://discord.test/hook", ...statusEnv });
  const probes = new Map();
  const checks = [];
  const probe = {
    check: async (job) => {
      const { ok = true, takes = 0 } = probes.get(job.monitor_id)?.(clock) ?? {};
      checks.push({ monitor_id: job.monitor_id, due_at: job.due_at, at: clock });
      clock += takes;
      return persistProbe({ ...databases, STATUS_MONITORING: status }, {
        monitor_id: job.monitor_id, source: "http-monitoring", ok, checked_at: clock, latency_ms: takes, occurrence_key: job.occurrence_key,
      });
    },
  };
  const coordinator = new MonitoringCoordinator({
    storage,
    getWebSockets: () => [...sockets],
    waitUntil: (promise) => background.push(promise),
  }, { ...databases, STATUS_MONITORING: status, HTTP_MONITORING: probe });
  const settle = async () => { while (background.length) await Promise.all(background.splice(0)); };

  return {
    checks,
    messages,
    storage,
    coordinator,
    now: () => clock,
    db: databases.MONITORING_DB,
    probe: (id, behaviour) => probes.set(id, behaviour),
    async addMonitor(id, kind, { severity = "critical", anchor, interval = 30 } = {}) {
      await databases.MONITORING_DB.prepare(
        "INSERT INTO monitors (id,name,kind,severity,created_at,updated_at) VALUES (?,?,?,?,0,0)",
      ).bind(id, id, kind, severity).run();
      if (anchor === undefined) return;
      await databases.SCHEDULING_DB.prepare(
        "INSERT INTO schedules (id,monitor_id,protocol_route,interval_seconds,anchor_at,created_at,updated_at) VALUES (?,?,?,?,?,0,0)",
      ).bind(`schedule:${id}`, id, kind, interval, anchor).run();
      await coordinator.rescheduleAlarm();
    },
    // A device whose agent is connected and has just sent a heartbeat.
    async connect(id, timeoutMs = 45_000) {
      let attachment = { monitor_id: id, timeout_ms: timeoutMs, deadline_at: clock + timeoutMs };
      const socket = {
        serializeAttachment: (value) => { attachment = structuredClone(value); },
        deserializeAttachment: () => structuredClone(attachment),
        send() {},
        close() {},
      };
      sockets.add(socket);
      await coordinator.webSocketMessage(socket, JSON.stringify({ type: "heartbeat", device_id: id }));
      await settle();
      return {
        async heartbeat() {
          await coordinator.webSocketMessage(socket, JSON.stringify({ type: "heartbeat", device_id: id }));
          await settle();
        },
        async close(code = 1000) {
          sockets.delete(socket);
          await coordinator.webSocketClose(socket, code, "", code === 1000);
          await settle();
        },
      };
    },
    // Fires every alarm due before the given time has passed.
    async advance(milliseconds) {
      const end = clock + milliseconds;
      for (let alarms = 0; storage.alarm !== null && storage.alarm <= end; alarms += 1) {
        if (alarms > 10_000) throw new Error("alarm loop");
        clock = Math.max(clock, storage.alarm);
        storage.alarm = null;
        await coordinator.alarm();
        await settle();
      }
      clock = Math.max(clock, end);
    },
    async state(id) {
      return (await databases.MONITORING_DB.prepare("SELECT state FROM monitor_state WHERE monitor_id=?").bind(id).first())?.state;
    },
  };
}
