export const MONITOR_KINDS = Object.freeze(["http", "tcp", "udp", "presence"]);
export const MONITOR_STATES = Object.freeze(["UP", "SUSPECT", "DOWN", "RECOVERING", "UNKNOWN"]);
export const INCIDENT_SEVERITIES = Object.freeze(["info", "warning", "critical"]);
export const INCIDENT_STATUSES = Object.freeze(["open", "acknowledged", "resolved"]);

export const CONTRACTS = Object.freeze({
  monitor: Object.freeze({
    required: ["id", "name", "kind", "severity", "failure_threshold", "recovery_threshold"],
    kinds: MONITOR_KINDS,
  }),
  schedule: Object.freeze({
    required: ["id", "monitor_id", "protocol_route", "interval_seconds", "anchor_at", "enabled"],
    interval_seconds: { minimum: 30, maximum: 300, multipleOf: 30 },
  }),
  probe_result: Object.freeze({
    required: ["monitor_id", "source", "ok", "checked_at"],
    optional: ["protocol", "latency_ms", "detail", "occurrence_key", "trustworthy"],
  }),
  incident_event: Object.freeze({
    required: ["incident_id", "monitor_id", "event", "severity", "summary"],
  }),
  api: Object.freeze({
    public: "/api/public",
    private: "/api/private",
    admin: "/api/admin/snapshot",
    messenger_callback: "/api/callbacks/messenger",
  }),
});

export function nextDue(schedule, now) {
  const anchor = Number(schedule.anchor_at);
  const interval = Number(schedule.interval_seconds) * 1000;
  if (!Number.isFinite(anchor) || !Number.isFinite(interval) || interval <= 0) {
    throw new TypeError("invalid schedule");
  }
  if (now < anchor) return anchor;
  return anchor + (Math.floor((now - anchor) / interval) + 1) * interval;
}

export function isDueAt(schedule, timestamp) {
  const anchor = Number(schedule.anchor_at);
  const interval = Number(schedule.interval_seconds) * 1000;
  return Number.isFinite(anchor)
    && Number.isFinite(interval)
    && interval > 0
    && timestamp >= anchor
    && (timestamp - anchor) % interval === 0;
}

export function occurrenceKey(scheduleId, dueAt) {
  return `${scheduleId}:${Number(dueAt)}`;
}

export function normalizeProbeResult(input) {
  if (!input || typeof input !== "object") throw new TypeError("probe result must be an object");
  if (!input.monitor_id || !input.source) throw new TypeError("probe result requires monitor_id and source");
  const checkedAt = typeof input.checked_at === "string" ? Date.parse(input.checked_at) : Number(input.checked_at);
  if (!Number.isFinite(checkedAt)) throw new TypeError("probe result checked_at is invalid");
  return {
    monitor_id: String(input.monitor_id),
    source: String(input.source),
    protocol: input.protocol ? String(input.protocol) : String(input.source).replace(/-monitoring$/, ""),
    ok: Boolean(input.ok),
    checked_at: checkedAt,
    latency_ms: input.latency_ms == null ? null : Number(input.latency_ms),
    detail: input.detail ?? input.error ?? null,
    occurrence_key: input.occurrence_key ? String(input.occurrence_key) : null,
    trustworthy: input.trustworthy !== false,
  };
}

export function transitionState({
  previous = "UP",
  ok,
  trustworthy = true,
  failures = 0,
  successes = 0,
  failureThreshold = 3,
  recoveryThreshold = 1,
}) {
  if (!MONITOR_STATES.includes(previous)) throw new TypeError(`invalid state: ${previous}`);
  if (!trustworthy) return { state: "UNKNOWN", failures, successes };

  if (ok) {
    const nextSuccesses = successes + 1;
    if (previous === "DOWN" || previous === "RECOVERING" || previous === "UNKNOWN") {
      return {
        state: nextSuccesses >= recoveryThreshold ? "UP" : "RECOVERING",
        failures: 0,
        successes: nextSuccesses,
      };
    }
    return { state: "UP", failures: 0, successes: 1 };
  }

  const nextFailures = failures + 1;
  const effectiveFailureThreshold = Math.max(3, Number(failureThreshold) || 3);
  if (previous === "DOWN" || previous === "RECOVERING") {
    return { state: "DOWN", failures: nextFailures, successes: 0 };
  }
  return {
    state: nextFailures >= effectiveFailureThreshold ? "DOWN" : "SUSPECT",
    failures: nextFailures,
    successes: 0,
  };
}

export function publicSlug(value) {
  const slug = String(value || "component")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return slug || "component";
}

export function utcDay(timestamp) {
  return new Date(Number(timestamp)).toISOString().slice(0, 10);
}

export async function persistProbe(env, input) {
  const result = normalizeProbeResult(input);
  const db = env.MONITORING_DB;
  await db.prepare(
    "INSERT INTO latest_results (monitor_id,occurrence_key,checked_at,ok,trustworthy,latency_ms,detail,result_json) VALUES (?,?,?,?,?,?,?,?) "
      + "ON CONFLICT(monitor_id) DO UPDATE SET occurrence_key=excluded.occurrence_key,checked_at=excluded.checked_at,ok=excluded.ok,trustworthy=excluded.trustworthy,latency_ms=excluded.latency_ms,detail=excluded.detail,result_json=excluded.result_json",
  ).bind(
    result.monitor_id,
    result.occurrence_key,
    result.checked_at,
    result.ok ? 1 : 0,
    result.trustworthy ? 1 : 0,
    result.latency_ms,
    result.detail,
    JSON.stringify({ ...input, ...result }),
  ).run();

  if (result.trustworthy) {
    const latency = Number.isFinite(result.latency_ms) ? result.latency_ms : 0;
    const hasLatency = Number.isFinite(result.latency_ms) ? 1 : 0;
    // One row per check, for the 24-hour response-time chart. Only successful
    // checks carry a meaningful latency; a timeout's elapsed time is the
    // timeout setting, which would flatten the series into a plateau.
    if (hasLatency && result.ok) {
      await db.prepare(
        "INSERT INTO latency_samples (monitor_id,checked_at,latency_ms) VALUES (?,?,?) ON CONFLICT(monitor_id,checked_at) DO NOTHING",
      ).bind(result.monitor_id, result.checked_at, result.latency_ms).run();
    }
    await db.prepare(
      "INSERT INTO uptime_daily (monitor_id,day,total_checks,successful_checks,failed_checks,latency_total_ms,latency_samples,last_checked_at) VALUES (?,?,?,?,?,?,?,?) "
        + "ON CONFLICT(monitor_id,day) DO UPDATE SET total_checks=total_checks+1,successful_checks=successful_checks+excluded.successful_checks,failed_checks=failed_checks+excluded.failed_checks,latency_total_ms=latency_total_ms+excluded.latency_total_ms,latency_samples=latency_samples+excluded.latency_samples,last_checked_at=excluded.last_checked_at",
    ).bind(
      result.monitor_id,
      utcDay(result.checked_at),
      1,
      result.ok ? 1 : 0,
      result.ok ? 0 : 1,
      latency,
      hasLatency,
      result.checked_at,
    ).run();
  }

  const state = await db.prepare("SELECT state FROM monitor_state WHERE monitor_id=?").bind(result.monitor_id).first();
  if (result.trustworthy && result.ok && state?.state === "UP") {
    await db.prepare(
      "UPDATE monitor_state SET consecutive_failures=0,consecutive_successes=1,last_check_at=?,last_success_at=?,latency_ms=?,detail=?,updated_at=? WHERE monitor_id=?",
    ).bind(result.checked_at, result.checked_at, result.latency_ms, result.detail, result.checked_at, result.monitor_id).run();
  } else if (env.STATUS_MONITORING) {
    await env.STATUS_MONITORING.processResult(result);
  }
  return result;
}
