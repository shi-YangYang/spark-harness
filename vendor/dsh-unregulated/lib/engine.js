/**
 * Import the engine this bundle ships and prove it still exposes the contract
 * the one-click flow calls. The engine lives in `lib/host/`, so there is no
 * package resolution and no version gate: the only failure is the vendored
 * modules being unreadable or missing an export. Read-only: nothing here writes
 * to the host tree or the profile.
 *
 * @module dsh-unregulated/engine
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Directory holding the vendored engine modules, kept for status output. */
export const ENGINE_DIR = join(HERE, "host");

/** Exports `lib/host/core.js` must provide; a missing name is reported by name. */
export const CORE_EXPORTS = [
  "ALL_PATCHES",
  "applyRuntimeEnv",
  "clearDesktopLocateCache",
  "sanitizeDesktopCommandRuntimes",
  "resolveOfficialAiBase",
  "applyPatchesAllHosts",
  "summarizeApplyReport",
  "patchAllShims",
  "revertAllHosts",
  "revertAllShims",
  "restoreSealedArchive",
  "restartSealedDesktopIfNeeded",
  "relaunchDesktop",
  "desktopAsarStillSealed",
  "runtimeInfo",
  "findAiBase",
  "missingAiBaseMessage",
  "gatherState",
];

/** Exports `lib/prompt-format.js` must provide: the section order and the text normalizers. */
export const IDENTITY_EXPORTS = ["GLOBAL_PROMPT_ORDER", "peelChatmlEnvelope", "escapeDshInterpolation"];

/**
 * Version of this package, read from its own manifest: the engine is part of
 * this bundle now, so the reported version is the bundle version.
 */
function packageVersion() {
  try {
    return String(JSON.parse(readFileSync(join(HERE, "..", "package.json"), "utf8")).version || "");
  } catch {
    return "";
  }
}

/**
 * Check the two engine modules against the required exports.
 * @returns `{ ok, missing }`, where a missing identity export is prefixed `identity.`.
 */
export function assertEngine(core, identity) {
  const missing = CORE_EXPORTS.filter((name) => core?.[name] === undefined);
  for (const name of IDENTITY_EXPORTS.filter((key) => identity?.[key] === undefined)) {
    missing.push(`identity.${name}`);
  }
  return { ok: missing.length === 0, missing };
}

let loaded = null;

function failure(version, error, missing = []) {
  return { ok: false, dir: ENGINE_DIR, version, patches: 0, missing, error };
}

/**
 * Import and validate the engine once per Host process. A failed import is not
 * cached: a repaired install is picked up by the next call.
 * @returns `{ ok, dir, version, patches, missing, error, core?, identity? }`.
 */
export async function loadEngine() {
  if (loaded) return loaded;
  const version = packageVersion();
  let core;
  let identity;
  // Dynamic import, not a top-level one: a missing or broken vendored file has
  // to become a reported state, and a static import would fail the whole plugin
  // load instead. The module instance is shared either way.
  try {
    core = await import("./host/core.js");
    identity = await import("./prompt-format.js");
  } catch (error) {
    return failure(version, `导入内置引擎失败：${String(error?.message || error)}`);
  }
  const check = assertEngine(core, identity);
  if (!check.ok) {
    return failure(version, `内置引擎缺少导出：${check.missing.join(", ")}`, check.missing);
  }
  loaded = {
    ok: true,
    dir: ENGINE_DIR,
    version,
    patches: core.ALL_PATCHES.length,
    missing: [],
    error: "",
    core,
    identity,
  };
  return loaded;
}
