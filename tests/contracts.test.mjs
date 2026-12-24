import test from "node:test";
import assert from "node:assert/strict";

import {
  latestDue,
  nextDue,
  normalizeProbeResult,
  occurrenceKey,
  publicSlug,
  transitionState,
} from "../shared/contracts/index.mjs";

test("anchor schedules recover without drift or catch-up", () => {
  const schedule = { anchor_at: 1_000, interval_seconds: 30 };
  assert.equal(nextDue(schedule, 1_000), 31_000);
  assert.equal(nextDue(schedule, 72_345), 91_000);
  assert.equal(latestDue(schedule, 999), null);
  assert.equal(latestDue(schedule, 1_000), 1_000);
  assert.equal(latestDue(schedule, 61_000), 61_000);
  assert.equal(latestDue(schedule, 90_999), 61_000);
  assert.equal(occurrenceKey("schedule:web", 61_000), "schedule:web:61000");
});

test("canonical state machine applies thresholds and UNKNOWN semantics", () => {
  assert.deepEqual(
    transitionState({ previous: "UP", ok: false, failures: 0 }),
    { state: "SUSPECT", failures: 1, successes: 0 },
  );
  assert.equal(transitionState({ previous: "SUSPECT", ok: false, failures: 1 }).state, "SUSPECT");
  assert.equal(transitionState({ previous: "SUSPECT", ok: false, failures: 2 }).state, "DOWN");
  assert.equal(transitionState({ previous: "UP", ok: false, failures: 0, failureThreshold: 1 }).state, "SUSPECT");
  assert.equal(transitionState({ previous: "DOWN", ok: true, successes: 0, recoveryThreshold: 2 }).state, "RECOVERING");
  assert.equal(transitionState({ previous: "RECOVERING", ok: true, successes: 1, recoveryThreshold: 2 }).state, "UP");
  assert.equal(transitionState({ previous: "UP", ok: false, trustworthy: false }).state, "UNKNOWN");
});

test("probe results normalize timestamps and public names become safe slugs", () => {
  const result = normalizeProbeResult({ monitor_id: "web", source: "http-monitoring", ok: true, checked_at: "2026-08-22T00:00:00Z" });
  assert.equal(result.checked_at, 1_787_356_800_000);
  assert.equal(result.protocol, "http");
  assert.equal(publicSlug("IND's Space / Website"), "ind-s-space-website");
});
