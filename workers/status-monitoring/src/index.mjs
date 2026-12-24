import { WorkerEntrypoint } from "cloudflare:workers";
import {
  INCIDENT_SEVERITIES,
  MONITOR_KINDS,
  normalizeProbeResult,
  publicSlug,
  transitionState,
} from "../../../shared/contracts/index.mjs";
import { ADMIN_HTML, PRIVATE_HTML, PUBLIC_HTML } from "./ui.mjs";

const DAY = 86_400_000;
const PUBLIC_HISTORY_DAYS = 90;
const PRIVATE_HISTORY_DAYS = 30;
const SEVERITY = { info: 0, warning: 1, critical: 2 };
const STATE_RANK = { UP: 0, RECOVERING: 1, SUSPECT: 2, UNKNOWN: 3, DOWN: 4 };
const PUBLIC_HOSTS = new Set(["new.status.example.com"]);
const PRIVATE_HOST = "monitoring.example.com";
const ADMIN_HOST = "dash.monitoring.example.com";

const now = () => Date.now();
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  },
});
const page = (body) => new Response(body, {
  headers: {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
  },
});

function accessIdentity(request, env) {
  if (env.DEV_BYPASS_ACCESS === "1") return "development";
  const email = request.headers.get("Cf-Access-Authenticated-User-Email");
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  return email && jwt ? email : null;
}

function constantTimeEqual(left, right) {
  const a = new TextEncoder().encode(String(left || ""));
  const b = new TextEncoder().encode(String(right || ""));
  let difference = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    difference |= (a[index] || 0) ^ (b[index] || 0);
  }
  return difference === 0;
}

async function readJson(request) {
  // Chunked requests carry no content-length, so cap the bytes actually read
  // rather than trusting the header.
  if (Number(request.headers.get("content-length") || 0) > 65_536) throw new Error("request_too_large");
  const text = await request.text();
  if (text.length > 65_536) throw new Error("request_too_large");
  let body;
  try { body = JSON.parse(text); } catch { throw new Error("invalid_json"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid_json");
  return body;
}

function validId(value) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9:_-]{0,63}$/.test(value);
}

function timestamp(value) {
  const parsed = typeof value === "string" ? Date.parse(value) : Number(value);
  if (!Number.isFinite(parsed)) throw new Error("invalid_timestamp");
  return parsed;
}

async function activeMaintenance(env, monitor, at) {
  return env.MONITORING_DB.prepare(
    "SELECT id,reason FROM maintenance_windows WHERE starts_at<=? AND ends_at>? AND (monitor_id IS NULL OR monitor_id=? OR component_id=?) ORDER BY starts_at DESC LIMIT 1",
  ).bind(at, at, monitor.id, monitor.component_id).first();
}

async function addIncidentEvent(env, incidentId, eventType, data = {}) {
  await env.MONITORING_DB.prepare(
    "INSERT INTO incident_events (incident_id,event_type,created_at,data_json) VALUES (?,?,?,?)",
  ).bind(incidentId, eventType, now(), JSON.stringify(data)).run();
}

async function openIncident(env, monitor, result) {
  let incident = await env.MONITORING_DB.prepare(
    "SELECT * FROM incidents WHERE monitor_id=? AND status IN ('open','acknowledged') LIMIT 1",
  ).bind(monitor.id).first();
  if (incident) return { incident, created: false };
  const id = crypto.randomUUID();
  const summary = result.detail || `${monitor.name} is down`;
  await env.MONITORING_DB.prepare(
    "INSERT INTO incidents (id,monitor_id,severity,status,opened_at,summary) VALUES (?,?,?,?,?,?)",
  ).bind(id, monitor.id, monitor.severity, "open", result.checked_at, summary).run();
  await addIncidentEvent(env, id, "opened", { detail: result.detail, source: result.source });
  incident = { id, monitor_id: monitor.id, severity: monitor.severity, status: "open", opened_at: result.checked_at, summary };
  return { incident, created: true };
}

async function resolveIncident(env, monitor, result) {
  const incident = await env.MONITORING_DB.prepare(
    "SELECT * FROM incidents WHERE monitor_id=? AND status IN ('open','acknowledged') LIMIT 1",
  ).bind(monitor.id).first();
  if (!incident) return null;
  await env.MONITORING_DB.prepare("UPDATE incidents SET status='resolved',resolved_at=? WHERE id=?")
    .bind(result.checked_at, incident.id).run();
  await addIncidentEvent(env, incident.id, "resolved", { detail: result.detail, source: result.source });
  return { ...incident, status: "resolved", resolved_at: result.checked_at };
}

async function acknowledgeIncident(env, incidentId, actor) {
  const incident = await env.MONITORING_DB.prepare(
    "SELECT * FROM incidents WHERE id=? AND status='open'",
  ).bind(incidentId).first();
  if (!incident) return null;
  const at = now();
  await env.MONITORING_DB.prepare(
    "UPDATE incidents SET status='acknowledged',acknowledged_at=?,acknowledged_by=? WHERE id=?",
  ).bind(at, actor, incidentId).run();
  await addIncidentEvent(env, incidentId, "acknowledged", { actor });
  return { ...incident, status: "acknowledged", acknowledged_at: at, acknowledged_by: actor };
}

// How long an outage must persist before anyone is paged. Presence monitors in
// particular flap for tens of seconds at a time; without a hold, every blip
// became a DOWN message immediately followed by a RECOVERED one.
const NOTIFY_CONFIRMATION_MS = 60_000;
// A failed delivery is retried for as long as the outage lasts. Recoveries are
// retried for a day, after which the news is stale.
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 15 * 60_000;
const RECOVERY_RETRY_WINDOW_MS = DAY;
const DELIVERY_TIMEOUT_MS = 10_000;
const DELIVERIES_PER_FLUSH = 20;

function retryDelay(attempts) {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

function channelEndpoint(env, channel) {
  return channel === "discord" ? env.DISCORD_WEBHOOK : env.MESSENGER_CALL_ENDPOINT;
}

async function minimumSeverity(env, channel) {
  const rule = await env.MONITORING_DB.prepare(
    "SELECT enabled,minimum_severity FROM notification_rules WHERE channel=? ORDER BY updated_at DESC LIMIT 1",
  ).bind(channel).first();
  if (!rule) return channel === "discord" ? "warning" : "critical";
  return rule.enabled ? rule.minimum_severity : null;
}

async function recordNotificationAttempt(env, incidentId, eventType, channel, ok, status, error) {
  const at = now();
  await env.MONITORING_DB.prepare(
    "INSERT INTO notification_attempts (incident_id,event_type,channel,attempted_at,ok,response_status,error) VALUES (?,?,?,?,?,?,?)",
  ).bind(incidentId, eventType, channel, at, ok ? 1 : 0, status, error).run();
  await env.MONITORING_DB.prepare(
    "INSERT INTO notification_deliveries (incident_id,event_type,channel,delivered_at,attempt_count,last_error) VALUES (?,?,?,?,1,?) "
      + "ON CONFLICT(incident_id,event_type,channel) DO UPDATE SET delivered_at=CASE WHEN excluded.delivered_at IS NOT NULL THEN excluded.delivered_at ELSE notification_deliveries.delivered_at END,attempt_count=notification_deliveries.attempt_count+1,last_error=excluded.last_error",
  ).bind(incidentId, eventType, channel, ok ? at : null, error).run();
  if (ok) await env.MONITORING_DB.prepare("UPDATE incidents SET last_notification_at=? WHERE id=?").bind(at, incidentId).run();
}

function notificationText(incident, eventType) {
  if (eventType === "opened") {
    return `${incident.severity === "critical" ? "🚨" : "⚠️"} ${incident.monitor_name} is DOWN${incident.summary ? `\n${incident.summary}` : ""}`;
  }
  // The outage alert never got through, so this is the first anyone hears of it.
  const minutes = Math.max(1, Math.round((incident.resolved_at - incident.opened_at) / 60_000));
  return `✅ RECOVERED: ${incident.monitor_name}${incident.opened_delivered_at ? "" : `\nIt was down for about ${minutes} min. The outage alert could not be delivered.`}`;
}

// Makes one delivery attempt. Returns whether it succeeded.
async function deliverChannel(env, incident, eventType, channel) {
  let body;
  const headers = { "content-type": "application/json" };
  if (channel === "discord") {
    body = { content: notificationText(incident, eventType), allowed_mentions: { parse: [] } };
  } else {
    headers.authorization = `Bearer ${env.MESSENGER_CALL_TOKEN || ""}`;
    body = {
      incident_id: incident.id,
      event: eventType,
      severity: incident.severity,
      monitor_name: incident.monitor_name,
      summary: incident.summary,
      callback_url: env.MESSENGER_CALLBACK_URL || "https://new.status.example.com/api/callbacks/messenger",
    };
  }
  let status = null;
  let error = null;
  try {
    const response = await fetch(channelEndpoint(env, channel), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    status = response.status;
    if (!response.ok) error = `HTTP ${status}`;
  } catch (failure) {
    error = String(failure?.message || failure);
  }
  await recordNotificationAttempt(env, incident.id, eventType, channel, error === null, status, error);
  return error === null;
}

// Every message still owed on a channel: outages past the confirmation window,
// and recoveries from outages that channel was told about, or should have been.
// An outage that ended inside the window was never attempted, so it stays silent.
async function owedNotifications(env, channel, at) {
  const minimum = await minimumSeverity(env, channel);
  if (minimum === null || !channelEndpoint(env, channel)) return [];
  const query = await env.MONITORING_DB.prepare(
    "SELECT i.id,i.monitor_id,i.severity,i.status,i.summary,i.opened_at,i.resolved_at,m.name monitor_name,m.component_id,"
      + "o.delivered_at opened_delivered_at,COALESCE(CASE WHEN i.status='resolved' THEN r.attempt_count ELSE o.attempt_count END,0) attempts,"
      + "(SELECT MAX(a.attempted_at) FROM notification_attempts a WHERE a.incident_id=i.id AND a.channel=? "
      + "AND a.event_type=CASE WHEN i.status='resolved' THEN 'resolved' ELSE 'opened' END) last_attempt_at "
      + "FROM incidents i JOIN monitors m ON m.id=i.monitor_id "
      + "LEFT JOIN notification_deliveries o ON o.incident_id=i.id AND o.event_type='opened' AND o.channel=? "
      + "LEFT JOIN notification_deliveries r ON r.incident_id=i.id AND r.event_type='resolved' AND r.channel=? "
      + "WHERE (i.status IN ('open','acknowledged') AND o.delivered_at IS NULL) "
      + "OR (i.status='resolved' AND i.resolved_at>? AND o.incident_id IS NOT NULL AND r.delivered_at IS NULL) "
      + "ORDER BY i.opened_at",
  ).bind(channel, channel, channel, at - RECOVERY_RETRY_WINDOW_MS).all();
  return (query.results || [])
    .filter((incident) => SEVERITY[incident.severity] >= SEVERITY[minimum])
    .map((incident) => ({
      channel,
      incident,
      eventType: incident.status === "resolved" ? "resolved" : "opened",
      dueAt: incident.attempts
        ? Number(incident.last_attempt_at || 0) + retryDelay(incident.attempts)
        : incident.status === "resolved" ? incident.resolved_at : incident.opened_at + NOTIFY_CONFIRMATION_MS,
    }));
}

// Called from the coordinator alarm, which is the only sender, so two sends of
// the same message cannot overlap. Returns when it next needs to run.
async function flushNotifications(env) {
  const at = now();
  const owed = (await Promise.all(["discord", "messenger"].map((channel) => owedNotifications(env, channel, at)))).flat();
  const wakeups = [];
  const due = [];
  for (const item of owed) {
    if (item.dueAt > at) {
      wakeups.push(item.dueAt);
      continue;
    }
    const maintenance = item.eventType === "opened"
      && await activeMaintenance(env, { id: item.incident.monitor_id, component_id: item.incident.component_id }, at);
    if (maintenance) wakeups.push(at + NOTIFY_CONFIRMATION_MS);
    else due.push(item);
  }
  due.sort((left, right) => left.dueAt - right.dueAt);
  if (due.length > DELIVERIES_PER_FLUSH) wakeups.push(at);
  let released = 0;
  await Promise.all(due.slice(0, DELIVERIES_PER_FLUSH).map(async ({ incident, eventType, channel }) => {
    if (await deliverChannel(env, incident, eventType, channel)) released += 1;
    else wakeups.push(now() + retryDelay(incident.attempts + 1));
  }));
  return { released, next_at: wakeups.length ? Math.min(...wakeups) : null };
}

async function processResult(env, input) {
  const result = normalizeProbeResult(input);
  const monitor = await env.MONITORING_DB.prepare(
    "SELECT * FROM monitors WHERE id=? AND enabled=1",
  ).bind(result.monitor_id).first();
  if (!monitor) return { error: "monitor_not_found" };
  const previous = await env.MONITORING_DB.prepare(
    "SELECT * FROM monitor_state WHERE monitor_id=?",
  ).bind(monitor.id).first();
  const before = previous?.state || "UP";
  const transition = transitionState({
    previous: before,
    ok: result.ok,
    trustworthy: result.trustworthy,
    failures: Number(previous?.consecutive_failures || 0),
    successes: Number(previous?.consecutive_successes || 0),
    failureThreshold: Number(monitor.failure_threshold || 3),
    recoveryThreshold: Number(monitor.recovery_threshold || 1),
  });
  const at = result.checked_at;

  await env.MONITORING_DB.prepare(
    "INSERT INTO monitor_state (monitor_id,state,consecutive_failures,consecutive_successes,last_change_at,last_check_at,last_success_at,last_failure_at,latency_ms,detail,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) "
      + "ON CONFLICT(monitor_id) DO UPDATE SET state=excluded.state,consecutive_failures=excluded.consecutive_failures,consecutive_successes=excluded.consecutive_successes,last_change_at=CASE WHEN monitor_state.state<>excluded.state THEN excluded.last_change_at ELSE monitor_state.last_change_at END,last_check_at=excluded.last_check_at,last_success_at=CASE WHEN ?=1 AND ?=1 THEN excluded.last_check_at ELSE monitor_state.last_success_at END,last_failure_at=CASE WHEN ?=0 AND ?=1 THEN excluded.last_check_at ELSE monitor_state.last_failure_at END,latency_ms=excluded.latency_ms,detail=excluded.detail,updated_at=excluded.updated_at",
  ).bind(
    monitor.id,
    transition.state,
    transition.failures,
    transition.successes,
    at,
    at,
    result.ok && result.trustworthy ? at : null,
    !result.ok && result.trustworthy ? at : null,
    result.latency_ms,
    result.detail,
    at,
    result.ok ? 1 : 0,
    result.trustworthy ? 1 : 0,
    result.ok ? 1 : 0,
    result.trustworthy ? 1 : 0,
  ).run();

  if (!result.trustworthy) return { state: "UNKNOWN", source_error: true };
  const maintenance = await activeMaintenance(env, monitor, at);

  if (transition.state === "DOWN") {
    if (maintenance) return { state: transition.state, previous_state: before, maintenance };
    const { incident } = await openIncident(env, monitor, result);
    await env.MONITORING_DB.prepare("UPDATE monitor_state SET current_incident_id=? WHERE monitor_id=?")
      .bind(incident.id, monitor.id).run();
    // Nothing is sent from here. flushNotifications releases outage pages once
    // they outlive the confirmation window, and sends recoveries.
  } else if (transition.state === "UP" && before !== "UP") {
    await resolveIncident(env, monitor, result);
    await env.MONITORING_DB.prepare("UPDATE monitor_state SET current_incident_id=NULL WHERE monitor_id=?")
      .bind(monitor.id).run();
  }

  return { state: transition.state, previous_state: before, maintenance: maintenance || null };
}

function worstState(rows) {
  return rows.reduce((state, row) => STATE_RANK[row.state || "UNKNOWN"] > STATE_RANK[state] ? row.state : state, "UP");
}

// Aggregates uptime_daily rows into one entry per calendar day for the given
// window, oldest first, so the status page can render a fixed-width tick bar.
function dailyHistory(rowsByDay, monitorIds, generatedAt, windowDays) {
  const days = [];
  const counts = [];
  let total = 0;
  let successful = 0;
  for (let index = 0; index < windowDays; index += 1) {
    const day = new Date(generatedAt - (windowDays - 1 - index) * DAY).toISOString().slice(0, 10);
    let checks = 0;
    let successes = 0;
    let latencyTotal = 0;
    let latencySamples = 0;
    for (const row of rowsByDay.get(day) || []) {
      if (!monitorIds.has(row.monitor_id)) continue;
      checks += Number(row.total_checks);
      successes += Number(row.successful_checks);
      latencyTotal += Number(row.latency_total_ms || 0);
      latencySamples += Number(row.latency_samples || 0);
    }
    total += checks;
    successful += successes;
    counts.push({ checks, successes });
    days.push({
      date: day,
      samples: checks,
      uptime: checks ? Number(((successes / checks) * 100).toFixed(3)) : null,
      // Mean of every latency sample recorded that day. Probes that never
      // report a latency (presence agents, connection failures) contribute no
      // samples, so the series stays null rather than collapsing to zero.
      latency_ms: latencySamples ? Number((latencyTotal / latencySamples).toFixed(2)) : null,
      status: checks === 0 ? "unknown" : successes === checks ? "operational" : successes === 0 ? "downtime" : "degraded",
    });
  }
  return { days, counts, uptime: total ? Number(((successful / total) * 100).toFixed(3)) : null };
}

function groupByDay(rows) {
  const byDay = new Map();
  for (const row of rows) {
    const bucket = byDay.get(row.day);
    if (bucket) bucket.push(row);
    else byDay.set(row.day, [row]);
  }
  return byDay;
}

// Response times are charted over 24 hours. Raw checks run as often as every 30
// seconds, so bucket them server-side: 288 five-minute means is denser than the
// chart can resolve at 150px tall and keeps the payload flat regardless of
// check interval. Gaps stay null so the line breaks instead of reading zero.
const RESPONSE_WINDOW = 24 * 60 * 60 * 1000;
const RESPONSE_BUCKET = 5 * 60 * 1000;
const RESPONSE_BUCKETS = RESPONSE_WINDOW / RESPONSE_BUCKET;

async function responseTimes(env, at) {
  // Anchor the window on the bucket currently being filled and count backwards,
  // so the newest sample always lands in the last slot. Deriving the start from
  // `at - RESPONSE_WINDOW` instead spans one boundary more than there are slots
  // and silently drops the most recent bucket.
  const first = Math.floor(at / RESPONSE_BUCKET) - (RESPONSE_BUCKETS - 1);
  const since = first * RESPONSE_BUCKET;
  const query = await env.MONITORING_DB.prepare(
    "SELECT monitor_id,CAST(checked_at/? AS INTEGER) bucket,AVG(latency_ms) latency_ms FROM latency_samples "
      + "WHERE checked_at>=? GROUP BY monitor_id,bucket ORDER BY bucket",
  ).bind(RESPONSE_BUCKET, since).all();
  const byMonitor = new Map();
  for (const row of query.results || []) {
    const slot = Number(row.bucket) - first;
    if (slot < 0 || slot >= RESPONSE_BUCKETS) continue;
    let series = byMonitor.get(row.monitor_id);
    if (!series) {
      series = { sum: new Float64Array(RESPONSE_BUCKETS), count: new Uint16Array(RESPONSE_BUCKETS) };
      byMonitor.set(row.monitor_id, series);
    }
    series.sum[slot] += Number(row.latency_ms);
    series.count[slot] += 1;
  }
  return { byMonitor, from: since };
}

// Several monitors can back one public component; chart their mean.
function mergeSeries(byMonitor, monitorIds, from) {
  const sum = new Float64Array(RESPONSE_BUCKETS);
  const count = new Uint16Array(RESPONSE_BUCKETS);
  let any = false;
  for (const id of monitorIds) {
    const series = byMonitor.get(id);
    if (!series) continue;
    any = true;
    for (let slot = 0; slot < RESPONSE_BUCKETS; slot += 1) {
      if (!series.count[slot]) continue;
      sum[slot] += series.sum[slot] / series.count[slot];
      count[slot] += 1;
    }
  }
  if (!any) return null;
  const values = [];
  let samples = 0;
  for (let slot = 0; slot < RESPONSE_BUCKETS; slot += 1) {
    if (count[slot]) {
      values.push(Number((sum[slot] / count[slot]).toFixed(2)));
      samples += 1;
    } else {
      values.push(null);
    }
  }
  return samples >= 2 ? { from, step: RESPONSE_BUCKET, values } : null;
}

async function publicAnnouncements(env, at) {
  const query = await env.MONITORING_DB.prepare(
    "SELECT id,title,body,starts_at,ends_at FROM announcements WHERE published=1 AND starts_at<=? AND (ends_at IS NULL OR ends_at>?) ORDER BY starts_at DESC LIMIT 3",
  ).bind(at, at).all();
  return query.results || [];
}

function windowUptime(counts, days) {
  const slice = counts.slice(-days);
  const total = slice.reduce((sum, entry) => sum + entry.checks, 0);
  if (!total) return null;
  const successful = slice.reduce((sum, entry) => sum + entry.successes, 0);
  return Number(((successful / total) * 100).toFixed(3));
}

async function publicSnapshot(env) {
  const generatedAt = now();
  const startDate = new Date(generatedAt - (PUBLIC_HISTORY_DAYS - 1) * DAY).toISOString().slice(0, 10);
  const [monitorQuery, historyQuery, incidentQuery, maintenanceQuery] = await Promise.all([
    env.MONITORING_DB.prepare(
      "SELECT c.id component_id,c.public_slug,c.public_name,c.name component_name,c.public_group,c.public_description,c.sort_order,m.id monitor_id,COALESCE(s.state,'UNKNOWN') state,s.last_check_at,s.latency_ms "
        + "FROM components c JOIN monitors m ON m.component_id=c.id AND m.enabled=1 LEFT JOIN monitor_state s ON s.monitor_id=m.id WHERE c.public=1 ORDER BY c.sort_order,c.name",
    ).all(),
    env.MONITORING_DB.prepare(
      "SELECT u.monitor_id,u.day,u.total_checks,u.successful_checks,u.failed_checks,u.latency_total_ms,u.latency_samples FROM uptime_daily u WHERE u.day>=? ORDER BY u.day",
    ).bind(startDate).all(),
    env.MONITORING_DB.prepare(
      "SELECT i.severity,i.status,i.opened_at,i.resolved_at,i.summary,c.public_slug,c.public_name,c.name component_name FROM incidents i JOIN monitors m ON m.id=i.monitor_id JOIN components c ON c.id=m.component_id WHERE c.public=1 AND i.opened_at>=? ORDER BY i.opened_at DESC LIMIT 30",
    ).bind(generatedAt - PUBLIC_HISTORY_DAYS * DAY).all(),
    // A window may target a monitor or a component; resolve either to the
    // owning component so only public scopes are ever disclosed.
    env.MONITORING_DB.prepare(
      "SELECT w.id,w.starts_at,w.ends_at,w.reason,"
        + "COALESCE(wc.public,mc.public,0) is_public,"
        + "COALESCE(wc.public_slug,mc.public_slug) slug,"
        + "COALESCE(wc.public_name,wc.name,mc.public_name,mc.name) label "
        + "FROM maintenance_windows w "
        + "LEFT JOIN components wc ON wc.id=w.component_id "
        + "LEFT JOIN monitors m ON m.id=w.monitor_id "
        + "LEFT JOIN components mc ON mc.id=m.component_id "
        + "WHERE w.ends_at>? ORDER BY w.starts_at LIMIT 50",
    ).bind(generatedAt - DAY).all(),
  ]);

  const [response, announcements] = await Promise.all([
    responseTimes(env, generatedAt),
    publicAnnouncements(env, generatedAt),
  ]);
  const rowsByDay = groupByDay(historyQuery.results || []);
  const byComponent = new Map();
  for (const row of monitorQuery.results || []) {
    const current = byComponent.get(row.component_id) || { meta: row, monitors: [] };
    current.monitors.push(row);
    byComponent.set(row.component_id, current);
  }

  const maintenance = (maintenanceQuery.results || [])
    .filter((window) => Number(window.is_public) === 1)
    .map((window) => ({
      id: window.id,
      starts_at: window.starts_at,
      ends_at: window.ends_at,
      reason: window.reason,
      components: window.label ? [window.label] : [],
      slugs: window.slug ? [window.slug] : [],
    }));
  const underMaintenance = new Set(
    maintenance
      .filter((window) => window.starts_at <= generatedAt && window.ends_at > generatedAt)
      .flatMap((window) => window.slugs),
  );

  const components = [];
  for (const { meta, monitors } of byComponent.values()) {
    const monitorIds = new Set(monitors.map((monitor) => monitor.monitor_id));
    const { days, counts, uptime } = dailyHistory(rowsByDay, monitorIds, generatedAt, PUBLIC_HISTORY_DAYS);
    const slug = meta.public_slug || publicSlug(meta.public_name || meta.component_name);
    components.push({
      slug,
      name: meta.public_name || meta.component_name,
      group: meta.public_group || "Services",
      description: meta.public_description || null,
      state: worstState(monitors),
      maintenance: underMaintenance.has(slug),
      last_check_at: Math.max(...monitors.map((monitor) => Number(monitor.last_check_at || 0))) || null,
      latency_ms: monitors.length === 1 ? monitors[0].latency_ms : null,
      uptime_90d: uptime,
      uptime_30d: windowUptime(counts, 30),
      history: days,
      response_times: mergeSeries(response.byMonitor, monitorIds, response.from),
    });
  }
  const overall = worstState(components);
  return {
    overall,
    components,
    announcements,
    maintenance: maintenance.map(({ slugs, ...window }) => window),
    incidents: (incidentQuery.results || []).map((incident) => ({
      component: incident.public_slug || publicSlug(incident.public_name || incident.component_name),
      component_name: incident.public_name || incident.component_name,
      severity: incident.severity,
      status: incident.status,
      opened_at: incident.opened_at,
      resolved_at: incident.resolved_at,
      summary: incident.summary,
    })),
    generated_at: generatedAt,
  };
}

async function privateSnapshot(env) {
  const generatedAt = now();
  const startDate = new Date(generatedAt - (PRIVATE_HISTORY_DAYS - 1) * DAY).toISOString().slice(0, 10);
  const [monitors, components, incidents, maintenance, notifications, history] = await Promise.all([
    env.MONITORING_DB.prepare(
      "SELECT m.*,s.state,s.last_change_at,s.last_check_at,s.last_success_at,s.last_failure_at,s.latency_ms,s.detail,s.current_incident_id,l.trustworthy FROM monitors m LEFT JOIN monitor_state s ON s.monitor_id=m.id LEFT JOIN latest_results l ON l.monitor_id=m.id ORDER BY m.name",
    ).all(),
    env.MONITORING_DB.prepare("SELECT * FROM components ORDER BY sort_order,name").all(),
    env.MONITORING_DB.prepare("SELECT * FROM incidents ORDER BY opened_at DESC LIMIT 100").all(),
    env.MONITORING_DB.prepare("SELECT * FROM maintenance_windows WHERE ends_at>? ORDER BY starts_at").bind(generatedAt).all(),
    env.MONITORING_DB.prepare("SELECT * FROM notification_rules ORDER BY channel").all(),
    env.MONITORING_DB.prepare(
      "SELECT monitor_id,day,total_checks,successful_checks,latency_total_ms,latency_samples FROM uptime_daily WHERE day>=? ORDER BY day",
    ).bind(startDate).all(),
  ]);
  const [schedules, response, announcements] = await Promise.all([
    env.SCHEDULING_DB.prepare("SELECT * FROM schedules ORDER BY id").all(),
    responseTimes(env, generatedAt),
    env.MONITORING_DB.prepare("SELECT * FROM announcements ORDER BY starts_at DESC LIMIT 50").all(),
  ]);
  const rowsByDay = groupByDay(history.results || []);
  return {
    monitors: (monitors.results || []).map((monitor) => {
      const { days, uptime } = dailyHistory(rowsByDay, new Set([monitor.id]), generatedAt, PRIVATE_HISTORY_DAYS);
      return {
        ...monitor,
        history: days,
        uptime_30d: uptime,
        response_times: mergeSeries(response.byMonitor, [monitor.id], response.from),
      };
    }),
    components: components.results || [],
    schedules: schedules.results || [],
    incidents: incidents.results || [],
    maintenance: maintenance.results || [],
    notification_rules: notifications.results || [],
    announcements: announcements.results || [],
    generated_at: generatedAt,
  };
}

function validateMonitor(id, input) {
  if (!validId(id)) throw new Error("invalid_monitor_id");
  if (!input.name || !MONITOR_KINDS.includes(input.kind)) throw new Error("invalid_monitor");
  if (!INCIDENT_SEVERITIES.includes(input.severity || "warning")) throw new Error("invalid_severity");
  if (input.kind === "http") {
    const target = new URL(input.target);
    if (!/^https?:$/.test(target.protocol)) throw new Error("invalid_http_target");
  }
  if (["tcp", "udp"].includes(input.kind)) {
    const port = Number(input.port);
    if (!input.target || !Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("invalid_socket_target");
  }
  const failureThreshold = Number(input.failure_threshold || 3);
  const recoveryThreshold = Number(input.recovery_threshold || 1);
  if (!Number.isInteger(failureThreshold) || failureThreshold < 3 || failureThreshold > 20
    || !Number.isInteger(recoveryThreshold) || recoveryThreshold < 1 || recoveryThreshold > 20) {
    throw new Error("invalid_threshold");
  }
}

async function upsertMonitor(env, id, input) {
  validateMonitor(id, input);
  const at = now();
  await env.MONITORING_DB.prepare(
    "INSERT INTO monitors (id,component_id,name,kind,target,port,enabled,severity,failure_threshold,recovery_threshold,public,public_name,config_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) "
      + "ON CONFLICT(id) DO UPDATE SET component_id=excluded.component_id,name=excluded.name,kind=excluded.kind,target=excluded.target,port=excluded.port,enabled=excluded.enabled,severity=excluded.severity,failure_threshold=excluded.failure_threshold,recovery_threshold=excluded.recovery_threshold,public=excluded.public,public_name=excluded.public_name,config_json=excluded.config_json,updated_at=excluded.updated_at",
  ).bind(
    id,
    input.component_id || null,
    String(input.name),
    input.kind,
    input.target || null,
    input.port == null ? null : Number(input.port),
    input.enabled === false ? 0 : 1,
    input.severity || "warning",
    Number(input.failure_threshold || 3),
    Number(input.recovery_threshold || 1),
    input.public ? 1 : 0,
    input.public_name || null,
    JSON.stringify(input.config || {}),
    at,
    at,
  ).run();
}

async function upsertComponent(env, id, input) {
  if (!validId(id) || !input.name) throw new Error("invalid_component");
  const at = now();
  await env.MONITORING_DB.prepare(
    "INSERT INTO components (id,name,public_name,public_slug,public_group,public_description,public,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?) "
      + "ON CONFLICT(id) DO UPDATE SET name=excluded.name,public_name=excluded.public_name,public_slug=excluded.public_slug,public_group=excluded.public_group,public_description=excluded.public_description,public=excluded.public,sort_order=excluded.sort_order,updated_at=excluded.updated_at",
  ).bind(
    id,
    String(input.name),
    input.public_name || null,
    input.public_slug || publicSlug(input.public_name || input.name),
    input.public_group || "Services",
    input.public_description ? String(input.public_description).slice(0, 280) : null,
    input.public ? 1 : 0,
    Number(input.sort_order || 0),
    at,
    at,
  ).run();
}

async function upsertSchedule(env, id, input) {
  if (!validId(id) || !validId(input.monitor_id)) throw new Error("invalid_schedule");
  const interval = Number(input.interval_seconds || 30);
  if (!["http", "tcp", "udp"].includes(input.protocol_route) || interval < 30 || interval > 300 || interval % 30) {
    throw new Error("invalid_schedule");
  }
  const monitor = await env.MONITORING_DB.prepare("SELECT kind FROM monitors WHERE id=?").bind(input.monitor_id).first();
  if (!monitor || monitor.kind !== input.protocol_route) throw new Error("schedule_monitor_mismatch");
  const at = now();
  await env.SCHEDULING_DB.prepare(
    "INSERT INTO schedules (id,monitor_id,protocol_route,interval_seconds,anchor_at,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?) "
      + "ON CONFLICT(id) DO UPDATE SET monitor_id=excluded.monitor_id,protocol_route=excluded.protocol_route,interval_seconds=excluded.interval_seconds,anchor_at=excluded.anchor_at,enabled=excluded.enabled,updated_at=excluded.updated_at",
  ).bind(id, input.monitor_id, input.protocol_route, interval, timestamp(input.anchor_at || at), input.enabled === false ? 0 : 1, at, at).run();
}

async function requestReschedule(env) {
  if (!env.INTERNAL_ADMIN_TOKEN) return;
  const stub = env.COORDINATOR.get(env.COORDINATOR.idFromName("global"));
  await stub.fetch("https://coordinator/internal/reschedule", {
    method: "POST",
    headers: { authorization: `Bearer ${env.INTERNAL_ADMIN_TOKEN}` },
  });
}

// Cloudflare Access injects its headers on any request that carries the
// session cookie, including one triggered from an attacker's page, so
// state-changing calls additionally require a same-origin fetch.
function sameOrigin(request, url) {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site) return site === "same-origin" || site === "none";
  const origin = request.headers.get("Origin");
  return !origin || origin === url.origin;
}

async function adminApi(request, env, url, actor) {
  if (request.method === "GET" && url.pathname === "/api/admin/snapshot") return json(await privateSnapshot(env));
  if (request.method !== "GET" && !sameOrigin(request, url)) return json({ error: "cross_origin_denied" }, 403);

  let match = url.pathname.match(/^\/api\/admin\/(monitors|components|schedules)\/([a-z0-9:_-]+)$/);
  if (match) {
    const [, collection, id] = match;
    if (request.method === "PUT") {
      const body = await readJson(request);
      if (collection === "monitors") await upsertMonitor(env, id, body);
      if (collection === "components") await upsertComponent(env, id, body);
      if (collection === "schedules") {
        await upsertSchedule(env, id, body);
        await requestReschedule(env);
      }
      return json({ ok: true, id });
    }
    if (request.method === "DELETE") {
      if (collection === "schedules") await env.SCHEDULING_DB.prepare("DELETE FROM schedules WHERE id=?").bind(id).run();
      if (collection === "monitors") {
        await env.SCHEDULING_DB.prepare("DELETE FROM schedules WHERE monitor_id=?").bind(id).run();
        await env.MONITORING_DB.prepare("DELETE FROM monitors WHERE id=?").bind(id).run();
      }
      if (collection === "components") await env.MONITORING_DB.prepare("DELETE FROM components WHERE id=?").bind(id).run();
      if (collection !== "components") await requestReschedule(env);
      return json({ ok: true, id });
    }
  }

  match = url.pathname.match(/^\/api\/admin\/agents\/([a-z0-9:_-]+)\/credential$/);
  if (match && request.method === "PUT") {
    const body = await readJson(request);
    if (typeof body.token !== "string" || body.token.length < 24) throw new Error("credential_too_short");
    const tokenHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.token)))]
      .map((byte) => byte.toString(16).padStart(2, "0")).join("");
    await env.MONITORING_DB.prepare(
      "INSERT INTO agent_credentials (monitor_id,token_sha256,created_at,revoked_at) VALUES (?,?,?,NULL) ON CONFLICT(monitor_id) DO UPDATE SET token_sha256=excluded.token_sha256,created_at=excluded.created_at,revoked_at=NULL",
    ).bind(match[1], tokenHash, now()).run();
    return json({ ok: true, monitor_id: match[1] });
  }
  if (match && request.method === "DELETE") {
    await env.MONITORING_DB.prepare("UPDATE agent_credentials SET revoked_at=? WHERE monitor_id=?").bind(now(), match[1]).run();
    return json({ ok: true, monitor_id: match[1] });
  }

  match = url.pathname.match(/^\/api\/admin\/incidents\/([^/]+)\/ack$/);
  if (match && request.method === "POST") {
    const incident = await acknowledgeIncident(env, match[1], actor);
    return incident ? json({ ok: true, incident }) : json({ error: "incident_not_open" }, 409);
  }

  if (url.pathname === "/api/admin/maintenance" && request.method === "POST") {
    const body = await readJson(request);
    const startsAt = timestamp(body.starts_at);
    const endsAt = timestamp(body.ends_at);
    if (endsAt <= startsAt || (!body.monitor_id && !body.component_id)) throw new Error("invalid_maintenance_window");
    const id = body.id && validId(body.id) ? body.id : `maintenance:${crypto.randomUUID()}`;
    await env.MONITORING_DB.prepare(
      "INSERT INTO maintenance_windows (id,monitor_id,component_id,starts_at,ends_at,reason,created_at,created_by) VALUES (?,?,?,?,?,?,?,?)",
    ).bind(id, body.monitor_id || null, body.component_id || null, startsAt, endsAt, body.reason || null, now(), actor).run();
    return json({ ok: true, id });
  }
  match = url.pathname.match(/^\/api\/admin\/maintenance\/([^/]+)$/);
  if (match && request.method === "DELETE") {
    await env.MONITORING_DB.prepare("DELETE FROM maintenance_windows WHERE id=?").bind(match[1]).run();
    return json({ ok: true, id: match[1] });
  }

  if (url.pathname === "/api/admin/announcements" && request.method === "POST") {
    const body = await readJson(request);
    const text = String(body.body || "").trim();
    if (!text || text.length > 2_000) throw new Error("invalid_announcement");
    const startsAt = body.starts_at ? timestamp(body.starts_at) : now();
    const endsAt = body.ends_at ? timestamp(body.ends_at) : null;
    if (endsAt !== null && endsAt <= startsAt) throw new Error("invalid_announcement_window");
    const id = body.id && validId(body.id) ? body.id : `announcement:${crypto.randomUUID()}`;
    await env.MONITORING_DB.prepare(
      "INSERT INTO announcements (id,title,body,starts_at,ends_at,published,created_at,created_by) VALUES (?,?,?,?,?,?,?,?) "
        + "ON CONFLICT(id) DO UPDATE SET title=excluded.title,body=excluded.body,starts_at=excluded.starts_at,ends_at=excluded.ends_at,published=excluded.published",
    ).bind(
      id,
      body.title ? String(body.title).slice(0, 160) : null,
      text,
      startsAt,
      endsAt,
      body.published === false ? 0 : 1,
      now(),
      actor,
    ).run();
    return json({ ok: true, id });
  }
  match = url.pathname.match(/^\/api\/admin\/announcements\/([^/]+)$/);
  if (match && request.method === "DELETE") {
    await env.MONITORING_DB.prepare("DELETE FROM announcements WHERE id=?").bind(match[1]).run();
    return json({ ok: true, id: match[1] });
  }

  match = url.pathname.match(/^\/api\/admin\/notification-rules\/(discord|messenger)$/);
  if (match && request.method === "PUT") {
    const body = await readJson(request);
    if (!INCIDENT_SEVERITIES.includes(body.minimum_severity || "warning")) throw new Error("invalid_severity");
    const at = now();
    await env.MONITORING_DB.prepare(
      "INSERT INTO notification_rules (id,channel,minimum_severity,enabled,config_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?) "
        + "ON CONFLICT(id) DO UPDATE SET minimum_severity=excluded.minimum_severity,enabled=excluded.enabled,config_json=excluded.config_json,updated_at=excluded.updated_at",
    ).bind(`default:${match[1]}`, match[1], body.minimum_severity || "warning", body.enabled === false ? 0 : 1, JSON.stringify(body.config || {}), at, at).run();
    return json({ ok: true, channel: match[1] });
  }
  return json({ error: "not_found" }, 404);
}

async function messengerCallback(request, env) {
  const authorization = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
  if (!env.MESSENGER_CALLBACK_SECRET || !constantTimeEqual(authorization, env.MESSENGER_CALLBACK_SECRET)) {
    return json({ error: "unauthorized" }, 401);
  }
  const body = await readJson(request);
  if (!body.incident_id || !["acknowledged", "failed", "completed"].includes(body.event)) {
    return json({ error: "invalid_callback" }, 400);
  }
  if (body.event === "acknowledged") await acknowledgeIncident(env, body.incident_id, "messenger-callback");
  await addIncidentEvent(env, body.incident_id, `messenger_${body.event}`, { call_id: body.call_id || null });
  return json({ ok: true });
}

export default class StatusMonitoring extends WorkerEntrypoint {
  async processResult(result) {
    return processResult(this.env, result);
  }

  async flushNotifications() {
    return flushNotifications(this.env);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();
    try {
      if (url.pathname === "/api/health") return json({ ok: true, service: "status-monitoring", time: now() });
      if (url.pathname === "/api/public") return json(await publicSnapshot(this.env));
      if (url.pathname === "/api/callbacks/messenger" && request.method === "POST") {
        return messengerCallback(request, this.env);
      }
      if (url.pathname === "/agent/ws") {
        const stub = this.env.COORDINATOR.get(this.env.COORDINATOR.idFromName("global"));
        return stub.fetch(request);
      }

      if (host === PRIVATE_HOST || host === ADMIN_HOST) {
        const actor = accessIdentity(request, this.env);
        if (!actor) return json({ error: "cloudflare_access_required" }, 401);
        if (host === PRIVATE_HOST) {
          if (url.pathname === "/api/private") return json(await privateSnapshot(this.env));
          if (url.pathname === "/") return page(PRIVATE_HTML);
          return json({ error: "not_found" }, 404);
        }
        if (url.pathname.startsWith("/api/admin/")) return adminApi(request, this.env, url, actor);
        if (url.pathname === "/") return page(ADMIN_HTML);
        return json({ error: "not_found" }, 404);
      }

      if (url.pathname === "/" && (PUBLIC_HOSTS.has(host) || host.endsWith(".workers.dev"))) return page(PUBLIC_HTML);
      return json({ error: "not_found" }, 404);
    } catch (error) {
      const message = String(error?.message || error);
      // Validation failures name the offending field; anything else may carry
      // SQL or binding internals, so only the log gets the detail.
      if (/invalid|too_large|mismatch|short/.test(message)) return json({ error: message }, 400);
      console.error("status-monitoring request failed", url.pathname, message);
      return json({ error: "internal_error" }, 500);
    }
  }
}
