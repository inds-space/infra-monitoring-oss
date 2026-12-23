import { WorkerEntrypoint } from "cloudflare:workers";
import { connect } from "cloudflare:sockets";
import { persistProbe } from "../../../shared/contracts/index.mjs";

function rejectAfter(milliseconds, message) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error(message)), milliseconds));
}

export default class TcpMonitoring extends WorkerEntrypoint {
  async check(job) {
    const monitor = await this.env.MONITORING_DB.prepare(
      "SELECT * FROM monitors WHERE id=? AND enabled=1 AND kind='tcp'",
    ).bind(job.monitor_id).first();
    if (!monitor) return { ok: false, error: "monitor_not_found" };

    let config = {};
    try { config = JSON.parse(monitor.config_json || "{}"); } catch {}
    const started = performance.now();
    const timeoutMs = Math.max(500, Math.min(30_000, Number(config.timeout_ms || 8_000)));
    let socket;
    let ok = false;
    let detail = "";

    try {
      socket = connect(
        { hostname: monitor.target, port: Number(monitor.port) },
        { secureTransport: config.secure_transport || "off", allowHalfOpen: false },
      );
      await Promise.race([socket.opened, rejectAfter(timeoutMs, "TCP timeout")]);
      if (config.send_text) {
        const writer = socket.writable.getWriter();
        await writer.write(new TextEncoder().encode(String(config.send_text)));
        writer.releaseLock();
      }
      if (config.expect_text) {
        const reader = socket.readable.getReader();
        const output = await Promise.race([reader.read(), rejectAfter(timeoutMs, "TCP read timeout")]);
        reader.releaseLock();
        const text = output?.value ? new TextDecoder().decode(output.value) : "";
        ok = text.includes(String(config.expect_text));
        detail = ok ? "TCP connected + assertion matched" : "TCP assertion failed";
      } else {
        ok = true;
        detail = "TCP connected";
      }
    } catch (error) {
      detail = String(error?.message || error);
    } finally {
      try { socket?.close(); } catch {}
    }

    return persistProbe(this.env, {
      monitor_id: monitor.id,
      occurrence_key: job.occurrence_key,
      checked_at: Date.now(),
      ok,
      latency_ms: Math.round((performance.now() - started) * 100) / 100,
      detail,
      source: "tcp-monitoring",
      protocol: "tcp",
    });
  }

  async fetch() {
    return new Response("Not Found", { status: 404 });
  }
}
