import { WorkerEntrypoint } from "cloudflare:workers";
import { persistProbe } from "../../../shared/contracts/index.mjs";

export default class HttpMonitoring extends WorkerEntrypoint {
  async check(job) {
    const monitor = await this.env.MONITORING_DB.prepare(
      "SELECT * FROM monitors WHERE id=? AND enabled=1 AND kind='http'",
    ).bind(job.monitor_id).first();
    if (!monitor) return { ok: false, error: "monitor_not_found" };

    let config = {};
    try { config = JSON.parse(monitor.config_json || "{}"); } catch {}
    const started = performance.now();
    const controller = new AbortController();
    const timeoutMs = Math.max(500, Math.min(30_000, Number(config.timeout_ms || 8_000)));
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let ok = false;
    let detail = "";
    let status = null;

    try {
      const response = await fetch(monitor.target, {
        method: String(config.method || "GET").toUpperCase(),
        redirect: config.follow_redirects === false ? "manual" : "follow",
        signal: controller.signal,
        headers: { "user-agent": "INDs-Space-Monitor/1.0", "cache-control": "no-cache" },
      });
      status = response.status;
      const exact = config.expected_status == null ? null : Number(config.expected_status);
      const minimum = Number(config.expected_status_min || 200);
      const maximum = Number(config.expected_status_max || 399);
      ok = exact == null ? status >= minimum && status <= maximum : status === exact;
      if (ok && config.body_contains) {
        const body = await response.text();
        ok = body.includes(String(config.body_contains));
        if (!ok) detail = "body assertion failed";
      }
      if (!detail) detail = `HTTP ${status}`;
    } catch (error) {
      detail = error?.name === "AbortError" ? "HTTP timeout" : String(error?.message || error);
    } finally {
      clearTimeout(timer);
    }

    return persistProbe(this.env, {
      monitor_id: monitor.id,
      occurrence_key: job.occurrence_key,
      checked_at: Date.now(),
      ok,
      latency_ms: Math.round((performance.now() - started) * 100) / 100,
      detail,
      source: "http-monitoring",
      protocol: "http",
      http_status: status,
    });
  }

  async fetch() {
    return new Response("Not Found", { status: 404 });
  }
}
