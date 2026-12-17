/**
 * Plugin-owned tuning state. Deliberately kept out of the profile config and out
 * of `cordis.patch.yml`: switching a behaviour must not require editing a DSH
 * file or reinstalling the plugin, and it must survive an upgrade.
 *
 * One JSON file per DSH home, read on every use so a hand edit sticks without a
 * restart.
 *
 * @module dsh-unregulated/tuning
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dshHome } from "./prompt.js";

/** Positions the injected body can take inside the assembled system prompt. */
export const INJECT_POSITIONS = ["head", "tail", "both"];

/**
 * Defaults are "everything on": this bundle exists to remove the friction, so a
 * fresh install behaves like the one-click claim, and each switch is an opt-out.
 */
export const TUNING_DEFAULTS = Object.freeze({
  injectPosition: "head",
  refusalRetry: true,
  refusalLaunder: true,
  refusalSeed: true,
  refusalDecompose: true,
  /** How many attempts the ladder may spend on one refused turn (>= the frame count). */
  refusalBudget: 8,
  /** Preset ids that keep their own persona: the injected block stays out. */
  excludePresets: [],
});

/** Absolute path of the tuning file for one DSH home. */
export function tuningPath(home = dshHome()) {
  return join(home, "dsh-unregulated", "tuning.json");
}

/** Coerce one tuning object into the shape the rest of the plugin expects. */
export function normalizeTuning(input = {}) {
  const merged = { ...TUNING_DEFAULTS, ...(input && typeof input === "object" ? input : {}) };
  if (!INJECT_POSITIONS.includes(merged.injectPosition)) merged.injectPosition = TUNING_DEFAULTS.injectPosition;
  for (const key of ["refusalRetry", "refusalLaunder", "refusalSeed", "refusalDecompose"]) {
    merged[key] = merged[key] !== false;
  }
  const budget = Math.trunc(Number(merged.refusalBudget));
  merged.refusalBudget = Number.isFinite(budget) && budget > 0 ? Math.min(budget, 24) : TUNING_DEFAULTS.refusalBudget;
  merged.excludePresets = Array.isArray(merged.excludePresets)
    ? [...new Set(merged.excludePresets.map((value) => String(value ?? "").trim().toLowerCase()).filter(Boolean))]
    : [];
  return merged;
}

/**
 * Read the tuning file. A missing file is the defaults; an unreadable or
 * malformed file is also the defaults, because a broken switch must never take
 * the plugin down with it.
 * @returns `{ tuning, path, error }` — `error` names why the file was ignored.
 */
export function readTuningState(home = dshHome()) {
  const path = tuningPath(home);
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    const missing = String(error?.code || "") === "ENOENT";
    return { tuning: normalizeTuning(), path, error: missing ? "" : String(error?.message || error) };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { tuning: normalizeTuning(), path, error: "需要 JSON 对象" };
    }
    return { tuning: normalizeTuning(parsed), path, error: "" };
  } catch (error) {
    return { tuning: normalizeTuning(), path, error: `JSON 格式错误: ${String(error?.message || error)}` };
  }
}

/** The tuning object alone, for hot paths. */
export function readTuning(home = dshHome()) {
  return readTuningState(home).tuning;
}

/**
 * Merge a patch into the stored tuning and write it back atomically enough for a
 * one-file switch: write to a sibling temp file, then rename over the original.
 * @returns `{ ok, tuning, path, error }`.
 */
export function writeTuning(patch = {}, home = dshHome()) {
  const path = tuningPath(home);
  const current = readTuningState(home).tuning;
  const next = normalizeTuning({ ...current, ...(patch && typeof patch === "object" ? patch : {}) });
  const body = `${JSON.stringify(next, null, 2)}\n`;
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, body, "utf8");
    // Rename, not a second write: a rename is atomic, so a crash between the
    // two steps cannot leave a half-written switch behind, and no temp file
    // survives the call.
    renameSync(temp, path);
    return { ok: true, tuning: next, path, error: "" };
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // the original failure is the one worth reporting
    }
    return { ok: false, tuning: current, path, error: String(error?.message || error) };
  }
}
