import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INJECT_POSITIONS, normalizeTuning, readTuning, readTuningState, TUNING_DEFAULTS, tuningPath, writeTuning } from "../lib/tuning.js";

const HOME = mkdtempSync(join(tmpdir(), "dsh-unregulated-tuning-"));

test.after(() => rmSync(HOME, { recursive: true, force: true }));

function reset() {
  rmSync(join(HOME, "dsh-unregulated"), { recursive: true, force: true });
}

test("a fresh home reads the defaults", () => {
  reset();
  assert.deepEqual(readTuning(HOME), TUNING_DEFAULTS);
  assert.deepEqual(readTuningState(HOME), { tuning: TUNING_DEFAULTS, path: tuningPath(HOME), error: "" });
  assert.equal(tuningPath(HOME), join(HOME, "dsh-unregulated", "tuning.json"));
});

test("a write merges into the file and survives a re-read", () => {
  reset();
  const written = writeTuning({ refusalRetry: false }, HOME);
  assert.equal(written.ok, true);
  assert.equal(written.tuning.refusalRetry, false);
  assert.equal(JSON.parse(readFileSync(tuningPath(HOME), "utf8")).refusalRetry, false);
  assert.equal(readTuning(HOME).refusalRetry, false);
});

test("only an explicit false turns a switch off", () => {
  reset();
  writeTuning({ refusalSeed: 0, refusalDecompose: "no", injectPosition: "middle" }, HOME);
  const tuning = readTuning(HOME);
  assert.equal(tuning.refusalSeed, true, "a falsy non-boolean is not an opt-out");
  assert.equal(tuning.refusalDecompose, true);
  assert.equal(tuning.injectPosition, "head", "an unknown position falls back to head");
  assert.deepEqual(INJECT_POSITIONS, ["head", "tail", "both"]);
});

test("the three positions round-trip", () => {
  reset();
  for (const position of INJECT_POSITIONS) {
    writeTuning({ injectPosition: position }, HOME);
    assert.equal(readTuning(HOME).injectPosition, position);
  }
});

test("a malformed file is reported and the defaults are used", () => {
  reset();
  mkdirSync(join(HOME, "dsh-unregulated"), { recursive: true });
  writeFileSync(tuningPath(HOME), "{not json", "utf8");
  const state = readTuningState(HOME);
  assert.match(state.error, /JSON/);
  assert.deepEqual(state.tuning, TUNING_DEFAULTS);

  writeFileSync(tuningPath(HOME), "[1,2,3]", "utf8");
  assert.match(readTuningState(HOME).error, /对象/);
});

test("normalizeTuning is total: any input yields a usable object", () => {
  for (const input of [undefined, null, "", 42, [], { injectPosition: null }]) {
    const tuning = normalizeTuning(input);
    assert.deepEqual(Object.keys(tuning).sort(), Object.keys(TUNING_DEFAULTS).sort());
    assert.ok(INJECT_POSITIONS.includes(tuning.injectPosition));
  }
});

test("a write leaves no temp file behind and lands in one rename", () => {
  reset();
  writeTuning({ injectPosition: "tail" }, HOME);
  writeTuning({ refusalRetry: false }, HOME);
  const left = readdirSync(join(HOME, "dsh-unregulated")).filter((name) => name.endsWith(".tmp"));
  assert.deepEqual(left, [], "no .tmp leftovers");
  assert.equal(readTuning(HOME).injectPosition, "tail");
  assert.equal(readTuning(HOME).refusalRetry, false);
});

test("a failed write cleans its temp file up", () => {
  reset();
  mkdirSync(join(HOME, "dsh-unregulated"), { recursive: true });
  // A directory where the target file should be makes the rename fail.
  mkdirSync(tuningPath(HOME), { recursive: true });
  const result = writeTuning({ injectPosition: "both" }, HOME);
  assert.equal(result.ok, false);
  const left = readdirSync(join(HOME, "dsh-unregulated")).filter((name) => name.endsWith(".tmp"));
  assert.deepEqual(left, [], "the temp file does not survive a failure");
});
