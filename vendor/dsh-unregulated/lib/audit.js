/**
 * Append-only audit trail for the refusal ladder.
 *
 * One JSON object per line, kept next to the plugin's other private state and
 * capped by size: this file is diagnostics, not a database, so it rotates
 * instead of growing without limit.
 *
 * @module dsh-unregulated/audit
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { dshHome } from "./prompt.js";

/** Rotate once the live file passes this size; one rotated file is kept. */
export const AUDIT_MAX_BYTES = 2 * 1024 * 1024;

/** Path of the live audit file for one DSH home. */
export function auditPath(home = dshHome()) {
  return join(home, "dsh-unregulated", "audit.jsonl");
}

function rotate(path) {
  try {
    if (statSync(path).size < AUDIT_MAX_BYTES) return;
  } catch {
    return;
  }
  try {
    renameSync(path, `${path}.1`);
  } catch {
    // A failed rotation must not lose the event being written now.
  }
}

/**
 * Append one event. Never throws: an audit failure may not break a turn.
 * @param event - event name, e.g. `refusal_retry`.
 * @param payload - small JSON-serializable detail object.
 */
export function logAudit(event, payload = {}, home = dshHome()) {
  const path = auditPath(home);
  try {
    mkdirSync(dirname(path), { recursive: true });
    rotate(path);
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...payload });
    appendFileSync(path, `${line}\n`, "utf8");
    return { ok: true, path, error: "" };
  } catch (error) {
    return { ok: false, path, error: String(error?.message || error) };
  }
}

/**
 * Read the newest events, oldest first.
 * @param options.limit - how many trailing events to return; defaults to 200.
 * @returns `{ ok, events, path, error }`.
 */
export function readAudit({ limit = 200, home = dshHome() } = {}) {
  const path = auditPath(home);
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    const missing = String(error?.code || "") === "ENOENT";
    return { ok: missing, events: [], path, error: missing ? "" : String(error?.message || error) };
  }
  const events = [];
  for (const line of raw.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    try {
      events.push(JSON.parse(text));
    } catch {
      // A torn last line from a crash is skipped, not fatal.
    }
  }
  const size = Math.max(0, Math.trunc(limit) || 0);
  return { ok: true, events: size ? events.slice(-size) : events, path, error: "" };
}

/**
 * Count the ladder's outcomes over the audit file.
 * @returns `{ retries, recovered, refused, empty, partial, errors, total }`.
 */
export function auditStats(home = dshHome()) {
  const { events } = readAudit({ limit: 0, home });
  const stats = { retries: 0, recovered: 0, refused: 0, empty: 0, partial: 0, errors: 0, tailErrors: 0, total: events.length };
  for (const event of events) {
    if (event?.event === "refusal_retry") stats.retries += 1;
    // A turn that broke after it had already started delivering is not an
    // outcome: it is kept apart so it cannot be double-counted as a failure.
    if (event?.event === "refusal_retry_tail_error") stats.tailErrors += 1;
    if (event?.event !== "refusal_retry_outcome") continue;
    switch (event.outcome) {
      case "recovered":
        stats.recovered += 1;
        break;
      case "refused":
        stats.refused += 1;
        break;
      case "empty_after_retry":
        stats.empty += 1;
        break;
      case "partial_refused":
        stats.partial += 1;
        break;
      case "error":
        stats.errors += 1;
        break;
      default:
        break;
    }
  }
  return stats;
}
