import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import {
  latestDue,
  nextDue,
  occurrenceKey,
  persistProbe,
} from "../../../shared/contracts/index.mjs";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const nowMs = () => Date.now();
// Used only for an alarm set by a version that did not record dispatched_until.
// Matches the shortest interval a schedule can have.
const FIRST_LOOKBACK_MS = 30_000;
const NOTIFY_RETRY_MS = 30_000;

async function sha256Hex(value) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(left, right) {
  const a = new TextEncoder().encode(String(left));
  const b = new TextEncoder().encode(String(right));
  let difference = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    difference |= (a[index] || 0) ^ (b[index] || 0);
  }
  return difference === 0;
}

// Older versions stored the deadline as a bare number.
function pendingDeadline(value) {
  return typeof value === "object" && value !== null
    ? { deadline_at: Number(value.deadline_at || 0), timeout_ms: Number(value.timeout_ms || 45_000) }
    : { deadline_at: Number(value || 0), timeout_ms: 45_000 };
}

// Nothing more to learn about an absent device once it is down or no longer
// monitored. During maintenance no incident opens, so keep checking in case the
// device is still missing when the window ends.
function presenceSettled(result) {
  return Boolean(result?.error) || (result?.state === "DOWN" && !result.maintenance);
}

export class MonitoringCoordinator extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/agent/ws") return this.handleAgent(request, url);
    if (url.pathname === "/health") {
      return json({ ok: true, service: "monitoring-coordinator", alarm: await this.ctx.storage.getAlarm() });
    }

    const expected = this.env.INTERNAL_ADMIN_TOKEN;
    const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
    if (!expected || !constantTimeEqual(supplied, expected)) return json({ error: "not_found" }, 404);

    if (url.pathname === "/internal/reschedule" && ["GET", "POST"].includes(request.method)) {
      return json({ ok: true, next_alarm_at: await this.rescheduleAlarm() });
    }
    if (url.pathname === "/internal/bootstrap" && ["GET", "POST"].includes(request.method)) {
      return json({
        ok: true,
        next_alarm_at: await this.rescheduleAlarm(),
        udp_public_jwk: await this.ensureUdpSigningKey(),
      });
    }
    return json({ error: "not_found" }, 404);
  }

  async ensureUdpSigningKey() {
    const existing = await this.ctx.storage.get("udp_signing_public_jwk");
    if (existing) return typeof existing === "string" ? JSON.parse(existing) : existing;
    const pair = await crypto.subtle.generateKey({
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    }, true, ["sign", "verify"]);
    const [privateKey, publicKey] = await Promise.all([
      crypto.subtle.exportKey("pkcs8", pair.privateKey),
      crypto.subtle.exportKey("jwk", pair.publicKey),
    ]);
    await this.ctx.storage.put({
      udp_signing_pkcs8: privateKey,
      udp_signing_public_jwk: JSON.stringify(publicKey),
    });
    return publicKey;
  }

  async signedUdpFetch(payload) {
    await this.ensureUdpSigningKey();
    const encodedPrivateKey = await this.ctx.storage.get("udp_signing_pkcs8");
    if (!encodedPrivateKey) throw new Error("udp signing key missing");
    const privateKey = await crypto.subtle.importKey(
      "pkcs8",
      encodedPrivateKey,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const body = JSON.stringify(payload);
    const timestamp = String(nowMs());
    const signature = new Uint8Array(await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      privateKey,
      new TextEncoder().encode(`${timestamp}.${body}`),
    ));
    let binary = "";
    for (const byte of signature) binary += String.fromCharCode(byte);
    const base64 = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    return fetch(this.env.UDP_FUNCTION_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-monitor-timestamp": timestamp,
        "x-monitor-signature": base64,
      },
      body,
    });
  }

  clientIp(request) {
    return request.headers.get("CF-Connecting-IP") || "unknown";
  }

  async authBlocked(ip) {
    const entry = await this.ctx.storage.get(`auth-failure:${ip}`);
    return entry && entry.reset_at > nowMs() && entry.count >= 10;
  }

  async recordAuthFailure(ip) {
    const key = `auth-failure:${ip}`;
    const current = await this.ctx.storage.get(key);
    const timestamp = nowMs();
    const next = !current || current.reset_at <= timestamp
      ? { count: 1, reset_at: timestamp + 60_000 }
      : { count: current.count + 1, reset_at: current.reset_at };
    await this.ctx.storage.put(key, next);
    return next.count;
  }

  async handleAgent(request, url) {
    const ip = this.clientIp(request);
    if (await this.authBlocked(ip)) return json({ error: "rate_limited" }, 429);
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      await this.recordAuthFailure(ip);
      return json({ error: "websocket_required" }, 426);
    }

    const monitorId = url.searchParams.get("monitor_id");
    const authorization = request.headers.get("Authorization") || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!monitorId || !token) {
      await this.recordAuthFailure(ip);
      return json({ error: "unauthorized" }, 401);
    }

    const tokenHash = await sha256Hex(token);
    const row = await this.env.MONITORING_DB.prepare(
      "SELECT m.id,m.kind,m.enabled,m.config_json,c.token_sha256,c.revoked_at FROM monitors m JOIN agent_credentials c ON c.monitor_id=m.id WHERE m.id=?",
    ).bind(monitorId).first();
    if (!row || row.kind !== "presence" || !row.enabled || row.revoked_at || !constantTimeEqual(row.token_sha256, tokenHash)) {
      await this.recordAuthFailure(ip);
      return json({ error: "unauthorized" }, 401);
    }

    await this.ctx.storage.delete(`auth-failure:${ip}`);
    let config = {};
    try { config = JSON.parse(row.config_json || "{}"); } catch {}
    const timeoutMs = Math.max(15_000, Math.min(300_000, Number(config.presence_timeout_seconds || 45) * 1000));
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [monitorId]);
    const timestamp = nowMs();
    server.serializeAttachment({
      monitor_id: monitorId,
      timeout_ms: timeoutMs,
      deadline_at: timestamp + timeoutMs,
      connected_at: timestamp,
      malformed_messages: 0,
    });
    await this.ctx.storage.delete(`presence_deadline:${monitorId}`);
    const state = await this.env.MONITORING_DB.prepare("SELECT state FROM monitor_state WHERE monitor_id=?").bind(monitorId).first();
    if (!state || state.state !== "UP") {
      this.ctx.waitUntil(this.reportPresence({
        monitor_id: monitorId,
        ok: true,
        checked_at: timestamp,
        detail: "agent connected",
      }));
    }
    await this.rescheduleAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(webSocket, message) {
    const attachment = webSocket.deserializeAttachment() || {};
    let data;
    try {
      data = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch {
      data = null;
    }
    if (!data || data.type !== "heartbeat" || (data.device_id && data.device_id !== attachment.monitor_id)) {
      attachment.malformed_messages = Number(attachment.malformed_messages || 0) + 1;
      webSocket.serializeAttachment(attachment);
      if (attachment.malformed_messages >= 5) webSocket.close(1008, "invalid heartbeat");
      return;
    }

    const timestamp = nowMs();
    attachment.deadline_at = timestamp + Number(attachment.timeout_ms || 45_000);
    attachment.malformed_messages = 0;
    webSocket.serializeAttachment(attachment);
    webSocket.send(JSON.stringify({ type: "heartbeat_ack", received_at: timestamp }));
    const state = await this.env.MONITORING_DB.prepare("SELECT state FROM monitor_state WHERE monitor_id=?").bind(attachment.monitor_id).first();
    if (!state || state.state !== "UP") {
      this.ctx.waitUntil(this.reportPresence({
        monitor_id: attachment.monitor_id,
        ok: true,
        checked_at: timestamp,
        detail: "heartbeat resumed",
      }));
    }
    await this.rescheduleAlarm();
  }

  // Reports a device result made outside the alarm. A state change may owe
  // someone a message, and only the alarm sends those, so bring it forward.
  async reportPresence(result) {
    const outcome = await this.env.STATUS_MONITORING.processResult({
      ...result,
      trustworthy: true,
      source: "presence",
    });
    if (outcome?.state && outcome.state !== outcome.previous_state) {
      await this.ctx.storage.put("notify_at", nowMs());
      await this.rescheduleAlarm();
    }
    return outcome;
  }

  async startPresenceDeadline(attachment, timestamp) {
    const timeoutMs = Number(attachment.timeout_ms || 45_000);
    await this.ctx.storage.put(`presence_deadline:${attachment.monitor_id}`, {
      deadline_at: timestamp + timeoutMs,
      timeout_ms: timeoutMs,
    });
  }

  async webSocketClose(webSocket, code, reason, wasClean) {
    const attachment = webSocket.deserializeAttachment() || {};
    if (!attachment.monitor_id) return;
    const timestamp = nowMs();
    await this.startPresenceDeadline(attachment, timestamp);
    if (!wasClean && code !== 1000) {
      this.ctx.waitUntil(this.reportPresence({
        monitor_id: attachment.monitor_id,
        ok: false,
        checked_at: timestamp,
        detail: `agent disconnected (${code}${reason ? `: ${reason}` : ""})`,
      }));
    }
    await this.rescheduleAlarm();
  }

  async webSocketError(webSocket) {
    const attachment = webSocket.deserializeAttachment() || {};
    if (!attachment.monitor_id) return;
    const timestamp = nowMs();
    await this.startPresenceDeadline(attachment, timestamp);
    this.ctx.waitUntil(this.reportPresence({
      monitor_id: attachment.monitor_id,
      ok: false,
      checked_at: timestamp,
      detail: "agent websocket error",
    }));
    await this.rescheduleAlarm();
  }

  // Picks the earliest moment anything needs attention. That moment may already
  // have passed: slow probes and D1 calls take time, and work that came due
  // meanwhile must run now rather than be dropped. setAlarm with a past time
  // fires immediately. The D1 read comes first so that an overlapping call
  // cannot replace a newer alarm with one computed from older storage.
  async rescheduleAlarm() {
    const schedules = await this.env.SCHEDULING_DB.prepare(
      "SELECT id,monitor_id,protocol_route,interval_seconds,anchor_at FROM schedules WHERE enabled=1",
    ).all();
    let dispatchedUntil = Number(await this.ctx.storage.get("dispatched_until") || 0);
    if (!dispatchedUntil) {
      dispatchedUntil = nowMs();
      await this.ctx.storage.put("dispatched_until", dispatchedUntil);
    }
    const pending = await this.ctx.storage.list({ prefix: "presence_deadline:" });
    const notifyAt = Number(await this.ctx.storage.get("notify_at") || 0);
    const candidates = [
      ...(schedules.results || []).map((schedule) => nextDue(schedule, dispatchedUntil)),
      ...this.ctx.getWebSockets().map((webSocket) => Number((webSocket.deserializeAttachment() || {}).deadline_at || 0)),
      ...[...pending.values()].map((value) => pendingDeadline(value).deadline_at),
      notifyAt,
    ].filter((value) => value > 0);
    if (!candidates.length) {
      await this.ctx.storage.deleteAlarm();
      return null;
    }
    const target = Math.min(...candidates);
    await this.ctx.storage.setAlarm(target);
    return target;
  }

  async claimOccurrence(schedule, dueAt) {
    const key = occurrenceKey(schedule.id, dueAt);
    const storageKey = `occurrence:${key}`;
    const claimed = await this.ctx.storage.transaction(async (transaction) => {
      if (await transaction.get(storageKey)) return false;
      await transaction.put(storageKey, { monitor_id: schedule.monitor_id, claimed_at: nowMs() });
      return true;
    });
    return { key, claimed };
  }

  async pruneOccurrenceClaims() {
    const cutoff = nowMs() - 7 * 24 * 60 * 60 * 1000;
    const claims = await this.ctx.storage.list({ prefix: "occurrence:" });
    const expired = [];
    for (const [key, value] of claims) if (Number(value?.claimed_at || 0) < cutoff) expired.push(key);
    if (expired.length) await this.ctx.storage.delete(expired);
  }

  // The response-time chart only ever reads the last 24 hours. Trimming to 25
  // keeps a margin for late writes while bounding the table. Runs at most
  // hourly so a 30-second alarm cadence does not turn into a delete storm.
  async pruneLatencySamples() {
    const timestamp = nowMs();
    const last = Number(await this.ctx.storage.get("latency_pruned_at") || 0);
    if (timestamp - last < 60 * 60 * 1000) return;
    await this.ctx.storage.put("latency_pruned_at", timestamp);
    await this.env.MONITORING_DB.prepare("DELETE FROM latency_samples WHERE checked_at < ?")
      .bind(timestamp - 25 * 60 * 60 * 1000).run();
  }

  async dispatchSchedule(schedule, dueAt) {
    const claim = await this.claimOccurrence(schedule, dueAt);
    if (!claim.claimed) return;
    const job = {
      schedule_id: schedule.id,
      monitor_id: schedule.monitor_id,
      due_at: dueAt,
      occurrence_key: claim.key,
    };
    try {
      if (schedule.protocol_route === "http") {
        if (!this.env.HTTP_MONITORING) throw new Error("HTTP_MONITORING binding missing");
        await this.env.HTTP_MONITORING.check(job);
        return;
      }
      if (schedule.protocol_route === "tcp") {
        if (!this.env.TCP_MONITORING) throw new Error("TCP_MONITORING binding missing");
        await this.env.TCP_MONITORING.check(job);
        return;
      }
      if (schedule.protocol_route !== "udp") throw new Error("unknown protocol route");
      if (!this.env.UDP_FUNCTION_URL) throw new Error("UDP Lambda URL missing");
      const monitor = await this.env.MONITORING_DB.prepare(
        "SELECT target,port,config_json FROM monitors WHERE id=? AND enabled=1 AND kind='udp'",
      ).bind(schedule.monitor_id).first();
      if (!monitor) throw new Error("udp monitor missing");
      let config = {};
      try { config = JSON.parse(monitor.config_json || "{}"); } catch {}
      const response = await this.signedUdpFetch({
        monitor_id: schedule.monitor_id,
        occurrence_key: claim.key,
        checked_at: nowMs(),
        host: monitor.target,
        port: Number(monitor.port),
        timeout_ms: Number(config.timeout_ms || 3_000),
        address_family: config.address_family || "any",
        payload: config.payload || "ping",
        payload_base64: config.payload_base64 || undefined,
        expected_response: config.expected_response,
        expected_response_base64: config.expected_response_base64,
      });
      const body = await response.json().catch(() => ({ error: `udp lambda HTTP ${response.status}` }));
      if (!response.ok) throw new Error(body.error || `udp lambda HTTP ${response.status}`);
      if (body.monitor_id && body.monitor_id !== schedule.monitor_id) throw new Error("udp result monitor mismatch");
      if (body.occurrence_key && body.occurrence_key !== claim.key) throw new Error("udp result occurrence mismatch");
      await persistProbe(this.env, {
        monitor_id: schedule.monitor_id,
        occurrence_key: claim.key,
        checked_at: body.checked_at || nowMs(),
        ok: Boolean(body.ok),
        trustworthy: true,
        latency_ms: body.latency_ms ?? null,
        detail: body.error || null,
        source: "udp-monitoring",
        protocol: "udp",
        lambda_result: body,
      });
    } catch (error) {
      await persistProbe(this.env, {
        monitor_id: schedule.monitor_id,
        occurrence_key: claim.key,
        checked_at: nowMs(),
        ok: false,
        trustworthy: false,
        latency_ms: null,
        detail: `monitoring source error: ${String(error?.message || error)}`,
        source: `${schedule.protocol_route}-monitoring`,
        protocol: schedule.protocol_route,
      });
    }
  }

  // Presence deadlines must be judged against the moment the alarm fired, not
  // against the clock after probes have been dispatched. This object is single
  // threaded: while the alarm awaits ~20 service-binding checks and their D1
  // writes, queued heartbeats cannot be delivered, so `deadline_at` is frozen
  // for the whole dispatch window. Measuring afterwards charged the agent for
  // the coordinator's own blocking and reported healthy devices as down.
  async evaluatePresence(timestamp) {
    const connected = new Map();
    for (const webSocket of this.ctx.getWebSockets()) {
      const attachment = webSocket.deserializeAttachment() || {};
      if (!attachment.monitor_id) continue;
      const connections = connected.get(attachment.monitor_id) || [];
      connections.push({ webSocket, attachment });
      connected.set(attachment.monitor_id, connections);
    }
    for (const [monitorId, connections] of connected) {
      const deadline = Math.max(...connections.map(({ attachment }) => Number(attachment.deadline_at || 0)));
      if (!deadline || deadline > timestamp) continue;
      const result = await this.env.STATUS_MONITORING.processResult({
        monitor_id: monitorId,
        ok: false,
        trustworthy: true,
        checked_at: timestamp,
        detail: "agent heartbeat deadline missed",
        source: "presence",
      });
      const nextDeadline = presenceSettled(result)
        ? 0
        : timestamp + Math.max(...connections.map(({ attachment }) => Number(attachment.timeout_ms || 45_000)));
      for (const { webSocket, attachment } of connections) {
        attachment.deadline_at = nextDeadline;
        webSocket.serializeAttachment(attachment);
      }
    }

    const pending = await this.ctx.storage.list({ prefix: "presence_deadline:" });
    for (const [key, value] of pending) {
      const { deadline_at: deadline, timeout_ms: timeoutMs } = pendingDeadline(value);
      if (deadline > timestamp) continue;
      const monitorId = key.slice("presence_deadline:".length);
      if (connected.has(monitorId)) {
        await this.ctx.storage.delete(key);
        continue;
      }
      const result = await this.env.STATUS_MONITORING.processResult({
        monitor_id: monitorId,
        ok: false,
        trustworthy: true,
        checked_at: timestamp,
        detail: "agent did not reconnect before deadline",
        source: "presence",
      });
      // One missed deadline is a single failure, which is never enough to count
      // as down. Keep checking until the device is down or reconnects. A device
      // that reconnected during the call above has already removed the key.
      if (await this.ctx.storage.get(key) === undefined) continue;
      if (presenceSettled(result)) await this.ctx.storage.delete(key);
      else await this.ctx.storage.put(key, { deadline_at: timestamp + timeoutMs, timeout_ms: timeoutMs });
    }
  }

  async alarm() {
    const firedAt = nowMs();
    await this.evaluatePresence(firedAt);

    const schedules = await this.env.SCHEDULING_DB.prepare(
      "SELECT id,monitor_id,protocol_route,interval_seconds,anchor_at FROM schedules WHERE enabled=1",
    ).all();
    // Run every schedule with a slot since the last alarm, not only those due at
    // this exact moment. Otherwise a check whose slot falls while another
    // monitor's slow probe is running would never run. Only the latest slot
    // counts, so a delay never causes a burst of catch-up checks.
    const dispatchedUntil = Number(await this.ctx.storage.get("dispatched_until") || firedAt - FIRST_LOOKBACK_MS);
    const due = (schedules.results || [])
      .map((schedule) => ({ schedule, dueAt: latestDue(schedule, firedAt) }))
      .filter(({ dueAt }) => dueAt !== null && dueAt > dispatchedUntil);
    await this.ctx.storage.put("dispatched_until", firedAt);
    await Promise.allSettled(due.map(({ schedule, dueAt }) => this.dispatchSchedule(schedule, dueAt)));

    // Outage pages are held for a confirmation window and released here, so a
    // blip that resolves before the window closes never reaches a channel. The
    // status Worker says when it next has something to send or retry.
    let notifyAt = null;
    await this.ctx.storage.delete("notify_at");
    try {
      notifyAt = (await this.env.STATUS_MONITORING.flushNotifications())?.next_at ?? null;
    } catch (error) {
      console.error("flushNotifications failed", String(error?.message || error));
      notifyAt = nowMs() + NOTIFY_RETRY_MS;
    }
    // A device may have changed state while messages were being sent; keep the
    // earlier request it left behind.
    const requested = await this.ctx.storage.get("notify_at");
    if (notifyAt !== null) await this.ctx.storage.put("notify_at", Math.min(notifyAt, requested ?? notifyAt));

    await this.pruneOccurrenceClaims();
    await this.pruneLatencySamples();
    await this.rescheduleAlarm();
  }
}

export default class CoordinatorEntrypoint extends WorkerEntrypoint {
  async fetch(request) {
    const stub = this.env.COORDINATOR.get(this.env.COORDINATOR.idFromName("global"));
    return stub.fetch(request);
  }
}
