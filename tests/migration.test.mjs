import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const wrangler = join(root, "node_modules", "wrangler", "bin", "wrangler.js");

test("legacy production schema migrates without losing operational history", () => {
  const persist = mkdtempSync(join(tmpdir(), "infra-monitoring-migration-"));
  const run = (file) => execFileSync(process.execPath, [
    wrangler,
    "d1", "execute", "monitoring",
    "--config", "workers/status-monitoring/wrangler.jsonc",
    "--local", "--persist-to", persist,
    "--file", file,
  ], { cwd: root, encoding: "utf8" });

  try {
    run("tests/fixtures/legacy-monitoring.sql");
    run("database/monitoring/migrations/0001_notion_reconciliation.sql");
    run("database/monitoring/seed.sql");
    run("database/monitoring/migrations/0002_three_failure_minimum.sql");
    run("database/monitoring/migrations/0003_cloudflare_dns_udp.sql");
    run("database/monitoring/migrations/0004_component_description.sql");
    run("database/monitoring/migrations/0005_response_times_and_announcements.sql");
    const result = run("tests/fixtures/post-migration-check.sql");
    assert.match(result, /"monitors": 1/);
    assert.match(result, /"incidents": 1/);
    assert.match(result, /"deliveries": 1/);
    assert.match(result, /"probe_table": 0/);
  } finally {
    rmSync(persist, { recursive: true, force: true });
  }
});
