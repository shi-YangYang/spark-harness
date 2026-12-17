import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditPath, auditStats, AUDIT_MAX_BYTES, logAudit, readAudit } from "../lib/audit.js";

const HOME = mkdtempSync(join(tmpdir(), "dsh-unregulated-audit-"));

test.after(() => rmSync(HOME, { recursive: true, force: true }));

test("events append as JSON lines", () => {
  rmSync(join(HOME, "dsh-unregulated"), { recursive: true, force: true });
  assert.equal(logAudit("refusal_retry", { attempt: 1, frame: "nudge" }, HOME).ok, true);
  assert.equal(logAudit("refusal_retry_outcome", { outcome: "recovered" }, HOME).ok, true);
  const lines = readFileSync(auditPath(HOME), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  const first = JSON.parse(lines[0]);
  assert.equal(first.event, "refusal_retry");
  assert.equal(first.attempt, 1);
  assert.match(first.at, /^\d{4}-\d{2}-\d{2}T/);
});

test("reading is oldest-first and respects the limit", () => {
  const { ok, events } = readAudit({ limit: 1, home: HOME });
  assert.equal(ok, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "refusal_retry_outcome", "the newest event comes back last");
});

test("a missing file is empty, not an error", () => {
  const empty = mkdtempSync(join(tmpdir(), "dsh-unregulated-audit-empty-"));
  try {
    assert.deepEqual(readAudit({ home: empty }), { ok: true, events: [], path: auditPath(empty), error: "" });
    assert.equal(logAudit("refusal_retry", {}, empty).ok, true);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the ladder counters add up", () => {
  rmSync(join(HOME, "dsh-unregulated"), { recursive: true, force: true });
  logAudit("refusal_retry", { attempt: 1 }, HOME);
  logAudit("refusal_retry_outcome", { outcome: "recovered" }, HOME);
  logAudit("refusal_retry", { attempt: 2 }, HOME);
  logAudit("refusal_retry_outcome", { outcome: "refused" }, HOME);
  logAudit("refusal_retry_outcome", { outcome: "empty_after_retry" }, HOME);
  logAudit("refusal_retry_outcome", { outcome: "partial_refused" }, HOME);
  logAudit("refusal_retry_outcome", { outcome: "error" }, HOME);
  assert.deepEqual(auditStats(HOME), {
    retries: 2,
    recovered: 1,
    refused: 1,
    empty: 1,
    partial: 1,
    errors: 1,
    tailErrors: 0,
    total: 7,
  });
});

test("an interrupted tail is counted apart from the ladder outcomes", () => {
  rmSync(join(HOME, "dsh-unregulated"), { recursive: true, force: true });
  logAudit("refusal_retry_outcome", { outcome: "recovered" }, HOME);
  logAudit("refusal_retry_tail_error", { error: "socket hang up" }, HOME);
  const stats = auditStats(HOME);
  assert.equal(stats.recovered, 1);
  assert.equal(stats.tailErrors, 1);
  assert.equal(stats.errors, 0, "a tail break is not an outcome failure");
});

test("a torn line is skipped rather than fatal", () => {
  rmSync(join(HOME, "dsh-unregulated"), { recursive: true, force: true });
  logAudit("refusal_retry", {}, HOME);
  writeFileSync(auditPath(HOME), `${readFileSync(auditPath(HOME), "utf8")}{"event":"torn"`, "utf8");
  const { events } = readAudit({ home: HOME });
  assert.equal(events.length, 1, "the complete line survives, the partial one is dropped");
});

test("the file rotates at the cap instead of growing", () => {
  rmSync(join(HOME, "dsh-unregulated"), { recursive: true, force: true });
  const padding = "x".repeat(1024);
  for (let i = 0; i < Math.ceil(AUDIT_MAX_BYTES / 1024) + 4; i += 1) logAudit("refusal_retry", { padding }, HOME);
  assert.ok(statSync(auditPath(HOME)).size < AUDIT_MAX_BYTES, "the live file stays under the cap");
  assert.ok(statSync(`${auditPath(HOME)}.1`).size > 0, "the previous file is kept");
});
