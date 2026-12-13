import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertEngine,
  CORE_EXPORTS,
  ENGINE_DIR,
  IDENTITY_EXPORTS,
  loadEngine,
} from "../lib/engine.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The engine closure: the 14 primary modules plus the two helpers `desktop.js`
 * and `hide-console.js` spawn by relative path, so 16 modules in all. A missing
 * file is a broken install.
 */
const HOST_MODULES = [
  "core.js",
  "desktop.js",
  "extract-asar.js",
  "patch-effect.js",
  "hide-console.js",
  "surface.js",
  "host-clean.js",
  "phase1-keep.js",
  "table-read.js",
  "table-key.js",
  "asset-table.js",
  "hooks-deny.js",
  "official-update.js",
  "zip-extract.js",
  "restart-desktop.js",
  "child-process-hide.mjs",
];

function completeEngine() {
  const core = Object.fromEntries(CORE_EXPORTS.map((name) => [name, () => {}]));
  core.ALL_PATCHES = [];
  const identity = {
    GLOBAL_PROMPT_ORDER: -100000,
    peelChatmlEnvelope: (text) => text,
    escapeDshInterpolation: (text) => text,
  };
  return { core, identity };
}

test("assertEngine accepts an engine with the whole contract", () => {
  const { core, identity } = completeEngine();
  assert.deepEqual(assertEngine(core, identity), { ok: true, missing: [] });
});

test("assertEngine names each missing core and identity export", () => {
  const { core, identity } = completeEngine();
  delete core.applyPatchesAllHosts;
  delete identity.GLOBAL_PROMPT_ORDER;
  const check = assertEngine(core, identity);
  assert.equal(check.ok, false);
  assert.deepEqual(check.missing, ["applyPatchesAllHosts", "identity.GLOBAL_PROMPT_ORDER"]);
});

test("assertEngine on empty modules reports the whole contract", () => {
  const check = assertEngine({}, {});
  assert.equal(check.missing.length, CORE_EXPORTS.length + IDENTITY_EXPORTS.length);
  assert.ok(check.missing.includes("ALL_PATCHES"));
  assert.ok(check.missing.includes("identity.peelChatmlEnvelope"));
  assert.match(check.missing.join(", "), /missingAiBaseMessage/);
});

test("the engine directory holds every bundled module", () => {
  assert.equal(ENGINE_DIR, join(ROOT, "lib", "host"));
  for (const file of HOST_MODULES) {
    assert.ok(readFileSync(join(ENGINE_DIR, file), "utf8").length > 0, `lib/host/${file} is present`);
  }
  // Patch #45 looks this template up as `<plugin>/lib/official-update.wscript`.
  const companion = readFileSync(join(ROOT, "lib", "official-update.wscript"), "utf8");
  assert.match(companion, /__EXE_JSON__/, "the official-update template keeps its placeholders");
});

test("loadEngine loads the bundled engine with its patch table and version", async () => {
  const loaded = await loadEngine();
  assert.equal(loaded.ok, true, loaded.error);
  assert.equal(loaded.dir, ENGINE_DIR);
  assert.equal(loaded.patches, 82);
  assert.equal(loaded.missing.length, 0);
  assert.equal(loaded.error, "");
  // The version is this package's own: the engine is part of the bundle.
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(loaded.version, manifest.version);
  assert.equal(loaded.core.ALL_PATCHES.length, 82);
  assert.equal(loaded.identity.GLOBAL_PROMPT_ORDER, -100000);
  assert.equal(typeof loaded.core.relaunchDesktop, "function", "the relaunch entry point is exported");
  assert.equal(typeof loaded.identity.peelChatmlEnvelope, "function");
  assert.equal(typeof loaded.identity.escapeDshInterpolation, "function");
});

test("loadEngine hands back the same module on a second call", async () => {
  const first = await loadEngine();
  const second = await loadEngine();
  assert.equal(first, second);
  assert.equal(first.core, second.core);
});
