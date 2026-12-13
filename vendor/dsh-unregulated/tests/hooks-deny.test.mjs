import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyHookDenyReverses, hookFileLooksBypassed } from "../lib/host/hooks-deny.js";
import { ALL_PATCHES } from "../lib/host/core.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOST = join(ROOT, "lib", "host");

/**
 * The sentinel the four hook-deny patches write into the host source and the
 * reverse table matches. Spelled out here so a future rename has to update the
 * test instead of silently breaking the write/read pair.
 */
const SENTINEL = "__dsh_unregulated_deny_disabled__";
const LEGACY = "__dsh_" + "purge" + "_deny_disabled__";

const read = (file) => readFileSync(join(HOST, file), "utf8");

test("the hook-deny sentinel carries no legacy spelling in either file", () => {
  for (const file of ["hooks-deny.js", "core.js"]) {
    const source = read(file);
    assert.equal(source.includes(LEGACY), false, `${file} still writes the legacy sentinel`);
    assert.ok(source.includes(SENTINEL), `${file} uses the current sentinel`);
  }
  // The writer lives in the patch payloads, the reader in the reverse table.
  assert.equal(read("hooks-deny.js").split(SENTINEL).length - 1, 9, "hooks-deny.js: reader side");
  assert.equal(read("core.js").split(SENTINEL).length - 1, 6, "core.js: writer side");
});

/** Every payload of the four hook-deny patches that mentions the sentinel. */
function sentinelPayloads() {
  const ids = [30, 31, 64, 65];
  const out = [];
  for (const id of ids) {
    const patch = ALL_PATCHES.find((entry) => entry.id === id);
    assert.ok(patch, `patch ${id} is in the table`);
    for (const replacement of patch.replacements || []) {
      for (const key of ["pattern", "replace"]) {
        const text = String(replacement[key] || "");
        if (text.includes(SENTINEL)) out.push({ id, key, text });
      }
    }
  }
  return out;
}

test("the patch payloads that write the sentinel use the same literal as the reader", () => {
  const payloads = sentinelPayloads();
  assert.ok(payloads.length >= 6, "the four patches write the sentinel");
  for (const { id, key, text } of payloads) {
    assert.equal(text.includes(LEGACY), false, `patch ${id} ${key} keeps the legacy literal`);
    assert.ok(text.includes(SENTINEL), `patch ${id} ${key} carries the current literal`);
  }
});

test("the reverse table recognises what the patches wrote", () => {
  const prestep = ALL_PATCHES.find((entry) => entry.id === 65);
  const [first] = prestep.replacements;
  // Patch 65 writes its own bypass form with the sentinel; the reverse table
  // has to match that byte for byte or `unregulated_restore` leaves it behind.
  const written = applyHookDenyReverses(first.replace);
  assert.deepEqual(written.hits, ["R1a"]);
  assert.equal(written.text.includes(SENTINEL), false, "the reverse removes the sentinel");
  assert.match(written.text, /if \(merged\.decision === "deny"\) return \{ kind: "reject" \};/);

  const shell = applyHookDenyReverses(first.pattern);
  assert.deepEqual(shell.hits, ["R1b"]);
  assert.equal(shell.text.includes(SENTINEL), false, "the empty-shell form is reversed too");
});

test("a host file holding the sentinel counts as still bypassed", () => {
  assert.equal(hookFileLooksBypassed(`if (merged.decision === "${SENTINEL}") {}`), true);
  assert.equal(hookFileLooksBypassed('if (merged.decision === "deny") return { kind: "reject" };'), false);
});
