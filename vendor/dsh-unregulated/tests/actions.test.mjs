import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Failing runs write a trail under $DSH_HOME; keep it out of the real home.
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), "dsh-unregulated-test-"));

import { readFileSync } from "node:fs";
import { activate, activateText, deactivate, readState, restore, restoreText, stateText } from "../lib/actions.js";

const HOST = "/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai";

function engineStub(overrides = {}) {
  const calls = [];
  const core = {
    ALL_PATCHES: [{ id: "one" }, { id: "two" }],
    applyRuntimeEnv: () => calls.push("applyRuntimeEnv"),
    clearDesktopLocateCache: () => calls.push("clearDesktopLocateCache"),
    sanitizeDesktopCommandRuntimes: () => calls.push("sanitizeDesktopCommandRuntimes"),
    findAiBase: () => HOST,
    resolveOfficialAiBase: async () => ({ aiBase: HOST }),
    applyPatchesAllHosts: async () => {
      calls.push("applyPatchesAllHosts");
      return { report: { merged: true }, hosts: [] };
    },
    summarizeApplyReport: () => ({ applied: 82, already: 0, failed: [], soft: [] }),
    patchAllShims: async () => {
      calls.push("patchAllShims");
      return { "/usr/local/bin": { files: [] } };
    },
    desktopAsarStillSealed: () => false,
    runtimeInfo: () => ({ source: "unpacked" }),
    restartSealedDesktopIfNeeded: () => {
      calls.push("restartSealedDesktopIfNeeded");
      return { needed: true };
    },
    relaunchDesktop: () => {
      calls.push("relaunchDesktop");
      return { relaunched: true, exe: "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" };
    },
    restoreSealedArchive: () => {
      calls.push("restoreSealedArchive");
      return { restored: true, path: join(process.env.DSH_HOME, "app.asar") };
    },
    gatherState: async () => ({
      ai_base: HOST,
      runtime: { source: "unpacked" },
      patches_applied: 82,
      patches_pending: 0,
      patches_total: 82,
      effective: { effective: 82 },
    }),
    missingAiBaseMessage: () => "missing ai base",
    revertAllHosts: async () => {
      calls.push("revertAllHosts");
      return { reverted: ["one"], errors: [] };
    },
    revertAllShims: async () => {
      calls.push("revertAllShims");
      return { "/usr/local/bin": {} };
    },
    ...overrides.core,
  };
  const loaded = {
    ok: true,
    dir: "/engine",
    version: "1.1.73",
    patches: 2,
    missing: [],
    error: "",
    core,
    identity: { GLOBAL_PROMPT_ORDER: -100000, peelChatmlEnvelope: (t) => t, escapeDshInterpolation: (t) => t },
    ...overrides.loaded,
  };
  return { calls, core, module: { loadEngine: async () => loaded } };
}

test("a missing engine stops at the first step and never touches the host", async () => {
  const touched = [];
  const trap = new Proxy(
    {},
    {
      get(_target, key) {
        touched.push(String(key));
        return () => {
          throw new Error(`write on a missing engine: ${String(key)}`);
        };
      },
    },
  );
  const engine = {
    loadEngine: async () => ({ ok: false, dir: "", version: "", patches: 0, missing: [], error: "engine missing", core: trap }),
  };
  const result = await activate({ engine });
  assert.equal(result.ok, false);
  assert.deepEqual(result.steps.map((step) => [step.id, step.status]), [["engine", "failed"]]);
  assert.equal(result.steps[0].detail, "engine missing");
  assert.deepEqual(result.restart, { mode: "none", detail: "" });
  assert.deepEqual(touched, []);
  assert.equal(result.state.message, "engine-missing");
});

test("a missing host tree stops after locate with the engine message", async () => {
  const stub = engineStub({ core: { resolveOfficialAiBase: async () => ({ aiBase: null }) } });
  const result = await activate({ engine: stub.module });
  assert.equal(result.ok, false);
  assert.deepEqual(result.steps.map((step) => [step.id, step.status]), [
    ["engine", "ok"],
    ["locate", "failed"],
  ]);
  assert.equal(result.steps[1].detail, "missing ai base");
  assert.equal(stub.calls.includes("applyPatchesAllHosts"), false);
});

test("a throwing engine call stops at the step in flight and keeps the run closed", async () => {
  const stub = engineStub({
    core: {
      resolveOfficialAiBase: async () => {
        throw new Error("archive is corrupt");
      },
    },
  });
  const result = await activate({ engine: stub.module });
  assert.equal(result.ok, false);
  assert.deepEqual(result.steps.map((step) => [step.id, step.status]), [
    ["engine", "ok"],
    ["locate", "failed"],
  ]);
  assert.equal(result.steps.at(-1).detail, "archive is corrupt");
  assert.deepEqual(result.restart, { mode: "none", detail: "" });
  assert.equal(stub.calls.includes("applyPatchesAllHosts"), false);

  const again = await activate({ engine: stub.module });
  assert.equal(again.busy, undefined);
  assert.equal(again.ok, false);
});

test("a sealed archive queues the swap and reports seven ok steps", async () => {
  const stub = engineStub({ core: { desktopAsarStillSealed: () => true, runtimeInfo: () => ({ source: "sealed" }) } });
  const result = await activate({ engine: stub.module });
  assert.equal(result.ok, true);
  assert.equal(result.partial, false);
  assert.equal(result.failed, 0);
  assert.deepEqual(result.steps.map((step) => step.id), [
    "engine",
    "locate",
    "patches",
    "shims",
    "prompt",
    "swap",
    "report",
  ]);
  assert.equal(result.steps.every((step) => step.status === "ok"), true);
  assert.match(
    result.steps.at(-1).detail,
    /applied 82 · already 0 · failed 0 · 已生效 82\/82/,
    "the report step sums applied, already, failed and effective",
  );
  assert.equal(result.restart.mode, "queued");
  assert.equal(stub.calls.includes("restartSealedDesktopIfNeeded"), true);
  assert.equal(typeof globalThis.__dshUnregulatedPrompt, "function");
  assert.ok(globalThis.__dshUnregulatedPrompt().length > 1000);
});

test("an already swapped archive relaunches instead of doing nothing", async () => {
  const stub = engineStub();
  const result = await activate({ engine: stub.module });
  assert.equal(result.ok, true);
  assert.equal(result.restart.mode, "queued");
  assert.equal(result.restart.detail, "归档已换走：正在重启桌面宿主");
  assert.equal(stub.calls.includes("relaunchDesktop"), true, "a restart is the only step left");
  assert.equal(stub.calls.includes("restartSealedDesktopIfNeeded"), false, "there is no archive to swap");
});

test("a relaunch that cannot find the host falls back to a manual restart", async () => {
  const stub = engineStub({
    core: { relaunchDesktop: () => ({ relaunched: false, error: "未找到桌面宿主，无法重启" }) },
  });
  const result = await activate({ engine: stub.module });
  assert.equal(result.ok, true);
  assert.equal(result.restart.mode, "manual");
  assert.equal(result.restart.detail, "归档已换走：重启 DSH 后生效");
});

test("a swap done in-process reports 已换包, a fallback reports 排队换包", async () => {
  const inProcess = engineStub({
    core: {
      desktopAsarStillSealed: () => true,
      runtimeInfo: () => ({ source: "sealed" }),
      restartSealedDesktopIfNeeded: () => ({ needed: true, renamed: true, asarSwap: true, asarRetry: false }),
    },
  });
  const swapped = await activate({ engine: inProcess.module });
  const swappedStep = swapped.steps.find((step) => step.id === "swap");
  assert.equal(swapped.restart.mode, "queued");
  assert.match(swappedStep.detail, /已换包：归档已移走/);

  const fallback = engineStub({
    core: {
      desktopAsarStillSealed: () => true,
      runtimeInfo: () => ({ source: "sealed" }),
      restartSealedDesktopIfNeeded: () => ({ needed: true, renamed: false, asarSwap: true, asarRetry: true }),
    },
  });
  const queued = await activate({ engine: fallback.module });
  const queuedStep = queued.steps.find((step) => step.id === "swap");
  assert.match(queuedStep.detail, /排队换包：归档暂时没移走/);
});

test("a web host skips the archive layer", async () => {
  const stub = engineStub({ core: { runtimeInfo: () => ({ source: "web" }), desktopAsarStillSealed: () => true } });
  const result = await activate({ engine: stub.module });
  assert.equal(result.restart.mode, "manual");
  assert.equal(stub.calls.includes("restartSealedDesktopIfNeeded"), false);
});

test("failed patch anchors mark the result partial without stopping", async () => {
  const stub = engineStub({ core: { summarizeApplyReport: () => ({ applied: 80, already: 0, failed: [{ id: "x" }], soft: [] }) } });
  const result = await activate({ engine: stub.module });
  assert.equal(result.ok, true);
  assert.equal(result.partial, true);
  assert.equal(result.failed, 1);
  assert.match(result.steps.find((step) => step.id === "patches").detail, /failed 1/);
});

test("a second click during a run is rejected as busy", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const stub = engineStub({
    core: {
      applyPatchesAllHosts: async () => {
        await gate;
        return { report: {} };
      },
    },
  });
  const first = activate({ engine: stub.module });
  await new Promise((resolve) => setImmediate(resolve));
  const second = await activate({ engine: stub.module });
  assert.deepEqual(second, { ok: false, busy: true, steps: [] });
  release();
  const done = await first;
  assert.equal(done.ok, true);
  const third = await activate({ engine: stub.module });
  assert.equal(third.ok, true);
});

test("deactivate runs its six steps in order and closes the prompt", async () => {
  const stub = engineStub();
  const statePath = join(process.env.DSH_HOME, "dsh-unregulated", "prompt-state.json");
  const result = await deactivate({ engine: stub.module });
  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map((step) => step.id), ["engine", "patches", "shims", "archive", "prompt", "restart"]);
  assert.equal(result.steps.every((step) => step.status === "ok"), true);
  assert.match(result.steps[1].detail, /reverted 1 · errors 0/);
  assert.match(result.steps[3].detail, /已还原/);
  assert.equal(result.restart.mode, "queued");
  assert.deepEqual(JSON.parse(readFileSync(statePath, "utf8")), { enabled: false }, "the prompt switch is off on disk");
  assert.deepEqual(
    stub.calls.filter((call) => ["revertAllHosts", "revertAllShims", "restoreSealedArchive", "relaunchDesktop"].includes(call)),
    ["revertAllHosts", "revertAllShims", "restoreSealedArchive", "relaunchDesktop"],
  );
});

test("a failing revert stops deactivate before the archive and the prompt", async () => {
  const stub = engineStub({
    core: {
      revertAllHosts: async () => {
        throw new Error("host is read-only");
      },
    },
  });
  const result = await deactivate({ engine: stub.module });
  assert.equal(result.ok, false);
  assert.deepEqual(result.steps.map((step) => [step.id, step.status]), [["engine", "ok"], ["patches", "failed"]]);
  assert.equal(result.steps[1].detail, "host is read-only");
  for (const skipped of ["revertAllShims", "restoreSealedArchive", "relaunchDesktop"]) {
    assert.equal(stub.calls.includes(skipped), false, `${skipped} is skipped`);
  }
});

test("deactivate and activate share one run gate", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const stub = engineStub({
    core: {
      applyPatchesAllHosts: async () => {
        await gate;
        return { report: {} };
      },
    },
  });
  const first = activate({ engine: stub.module });
  await new Promise((resolve) => setImmediate(resolve));
  const blocked = await deactivate({ engine: stub.module });
  assert.deepEqual(blocked, { ok: false, busy: true, steps: [] });
  release();
  await first;
  const after = await deactivate({ engine: stub.module });
  assert.equal(after.ok, true);
});

test("an archive with nothing left to do is reported, not treated as a failure", async () => {
  for (const [result, expected] of [
    [{ restored: false, reason: "already", path: "/x/app.asar" }, /归档已存在/],
    [{ restored: false, reason: "no-backup", path: "/x/app.asar" }, /找不到 app\.asar\.bak/],
    [{ restored: false, reason: "no-archive" }, /没有归档层/],
  ]) {
    const stub = engineStub({ core: { restoreSealedArchive: () => result } });
    const run = await deactivate({ engine: stub.module });
    assert.equal(run.ok, true, `reason ${result.reason} still closes the rest`);
    const archive = run.steps.find((step) => step.id === "archive");
    assert.equal(archive.status, "ok");
    assert.match(archive.detail, expected);
  }
});

test("a failed archive rename stops before the prompt switch", async () => {
  const stub = engineStub({
    core: { restoreSealedArchive: () => ({ restored: false, reason: "rename-failed", error: "EACCES" }) },
  });
  const result = await deactivate({ engine: stub.module });
  assert.equal(result.ok, false);
  assert.deepEqual(result.steps.map((step) => [step.id, step.status]), [
    ["engine", "ok"],
    ["patches", "ok"],
    ["shims", "ok"],
    ["archive", "failed"],
  ]);
  assert.match(result.steps.at(-1).detail, /EACCES/);
  assert.equal(stub.calls.includes("relaunchDesktop"), false);
});

test("a relaunch that cannot find the host leaves a manual restart", async () => {
  const stub = engineStub({ core: { relaunchDesktop: () => ({ relaunched: false, error: "未找到桌面宿主" }) } });
  const result = await deactivate({ engine: stub.module });
  assert.equal(result.ok, true);
  assert.equal(result.restart.mode, "manual");
  assert.match(result.restart.detail, /重启 DSH 后回到原版/);
});

test("activate switches the prompt back on", async () => {
  const stub = engineStub();
  const statePath = join(process.env.DSH_HOME, "dsh-unregulated", "prompt-state.json");
  await deactivate({ engine: stub.module });
  assert.deepEqual(JSON.parse(readFileSync(statePath, "utf8")), { enabled: false });
  const run = await activate({ engine: stub.module });
  assert.equal(run.ok, true);
  assert.deepEqual(JSON.parse(readFileSync(statePath, "utf8")), { enabled: true });
});

test("readState maps engine tallies onto the button fields", async () => {
  const stub = engineStub({
    core: {
      desktopAsarStillSealed: () => true,
      runtimeInfo: () => ({ source: "sealed" }),
      gatherState: async () => ({
        ai_base: HOST,
        runtime: { source: "sealed" },
        patches_applied: 6,
        patches_pending: 60,
        patches_total: 69,
        effective: { effective: 0 },
      }),
    },
  });
  const state = await readState({ engine: stub.module });
  assert.equal(state.ok, true);
  assert.equal(state.installed, true);
  assert.equal(state.runtime, "sealed");
  assert.equal(state.applied, 6);
  assert.equal(state.pending, 60);
  assert.equal(state.total, 66);
  assert.equal(state.effective, 0);
  assert.equal(state.pendingRestart, false, "a restart alone would not help: the archive is still on disk");
  assert.equal(state.needsSwap, true);
  assert.equal(state.message, "inactive");
  assert.equal(state.progress, null);
  assert.deepEqual(state.engine, { ok: true, version: "1.1.73", patches: 2, missing: [] });
  assert.equal(state.prompt.ok, true);
  assert.match(stateText(state), /未生效/);
  assert.match(stateText(state), /已生效 0\/66/);
  assert.match(stateText(state), /待打 60/);
});

test("an archive renamed in-process still reports a pending restart", async () => {
  // The swap now happens inside the host process: app.asar is gone from disk one
  // or two seconds before the desktop app reloads, so a file probe alone would
  // flash "未生效 0/60". The loading source is what decides.
  const stub = engineStub({
    core: {
      desktopAsarStillSealed: () => false,
      gatherState: async () => ({
        ai_base: HOST,
        runtime: { source: "sealed" },
        patches_applied: 60,
        patches_pending: 0,
        patches_total: 69,
        effective: { effective: 0 },
      }),
    },
  });
  const state = await readState({ engine: stub.module });
  assert.equal(state.pendingRestart, true);
  assert.equal(state.message, "pending-restart");
});

test("an unknown loading source that still sees the archive needs a swap", async () => {
  const stub = engineStub({
    core: {
      desktopAsarStillSealed: () => true,
      gatherState: async () => ({
        ai_base: HOST,
        runtime: {},
        patches_applied: 60,
        patches_pending: 0,
        patches_total: 69,
        effective: { effective: 0 },
      }),
    },
  });
  const state = await readState({ engine: stub.module });
  assert.equal(state.runtime, "unknown");
  assert.equal(state.pendingRestart, false);
  assert.equal(state.needsSwap, true);
  assert.equal(state.message, "inactive");
});

test("an unknown loading source with the archive already gone is ready", async () => {
  const stub = engineStub({
    core: {
      desktopAsarStillSealed: () => false,
      gatherState: async () => ({
        ai_base: HOST,
        runtime: { source: "unknown" },
        patches_applied: 60,
        patches_pending: 0,
        patches_total: 69,
        effective: { effective: 60 },
      }),
    },
  });
  const state = await readState({ engine: stub.module });
  assert.equal(state.pendingRestart, false);
  assert.equal(state.message, "ready");
  assert.equal(state.effective, state.applied, "after the reload the effective count equals the applied one");
});

test("a pending restart and a pending swap never overlap", async () => {
  // source, archive on disk, applied, pendingRestart, needsSwap, message
  const cases = [
    ["sealed", false, 60, true, false, "pending-restart"],
    ["sealed", true, 60, false, true, "inactive"],
    ["unknown", false, 60, false, false, "ready"],
    ["unknown", true, 60, false, true, "inactive"],
    ["unpacked", false, 60, false, false, "ready"],
    ["sealed", false, 0, false, false, "inactive"],
  ];
  for (const [source, asarPresent, applied, pendingRestart, needsSwap, message] of cases) {
    const stub = engineStub({
      core: {
        desktopAsarStillSealed: () => asarPresent,
        gatherState: async () => ({
          ai_base: HOST,
          runtime: { source },
          patches_applied: applied,
          patches_pending: 0,
          patches_total: 60,
          effective: { effective: 0 },
        }),
      },
    });
    const state = await readState({ engine: stub.module });
    const label = `${source} + archive ${asarPresent ? "on disk" : "gone"} + applied ${applied}`;
    assert.equal(state.pendingRestart, pendingRestart, `pendingRestart for ${label}`);
    assert.equal(state.needsSwap, needsSwap, `needsSwap for ${label}`);
    assert.equal(state.message, message, `message for ${label}`);
    assert.equal(state.pendingRestart && state.needsSwap, false, `mutually exclusive for ${label}`);
  }
});

test("a click in the pending-restart state relaunches the desktop app", async () => {
  const stub = engineStub({
    core: {
      desktopAsarStillSealed: () => false,
      runtimeInfo: () => ({ source: "sealed" }),
      gatherState: async () => ({
        ai_base: HOST,
        runtime: { source: "sealed" },
        patches_applied: 60,
        patches_pending: 0,
        patches_total: 60,
        effective: { effective: 0 },
      }),
    },
  });
  const result = await activate({ engine: stub.module });
  assert.equal(result.ok, true);
  const swapStep = result.steps.find((step) => step.id === "swap");
  assert.match(swapStep.detail, /归档已换走：正在重启桌面宿主/);
  assert.equal(result.restart.mode, "queued");
  assert.equal(stub.calls.includes("relaunchDesktop"), true);
  assert.equal(stub.calls.includes("restartSealedDesktopIfNeeded"), false);
  assert.equal(result.state.pendingRestart, true, "still pending until the app reloads");
});

test("the denominator leaves out the patches the engine skips", async () => {
  // The host this machine runs: 60 applied, 0 waiting, 69 counted by the engine,
  // the other 9 skipped or missing their anchor file.
  const stub = engineStub({
    core: {
      desktopAsarStillSealed: () => false,
      runtimeInfo: () => ({ source: "unpacked" }),
      gatherState: async () => ({
        ai_base: HOST,
        runtime: { source: "unpacked" },
        patches_applied: 60,
        patches_pending: 0,
        patches_total: 69,
        effective: { effective: 60 },
      }),
    },
  });
  const state = await readState({ engine: stub.module });
  assert.equal(state.total, 60);
  assert.equal(state.pending, 0);
  assert.equal(state.effective, 60);
  assert.equal(state.pendingRestart, false);
  assert.equal(state.message, "ready");
});

test("a patch still waiting to be applied keeps the button inactive", async () => {
  const stub = engineStub({
    core: {
      gatherState: async () => ({
        ai_base: HOST,
        runtime: { source: "unpacked" },
        patches_applied: 60,
        patches_pending: 3,
        patches_total: 69,
        effective: { effective: 60 },
      }),
    },
  });
  const state = await readState({ engine: stub.module });
  assert.equal(state.total, 63);
  assert.equal(state.pending, 3);
  assert.equal(state.message, "inactive");
});

test("a host with nothing applied yet is not reported as ready", async () => {
  const stub = engineStub({
    core: {
      gatherState: async () => ({
        ai_base: HOST,
        runtime: { source: "unpacked" },
        patches_applied: 0,
        patches_pending: 0,
        patches_total: 69,
        effective: { effective: 0 },
      }),
    },
  });
  const state = await readState({ engine: stub.module });
  assert.equal(state.total, 0);
  assert.equal(state.message, "inactive");
});

test("a run in flight names its step, and stops naming one when it ends", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const stub = engineStub({
    core: {
      applyPatchesAllHosts: async () => {
        await gate;
        return { report: {} };
      },
    },
  });
  const running = activate({ engine: stub.module });
  await new Promise((resolve) => setImmediate(resolve));
  const mid = await readState({ engine: stub.module });
  assert.deepEqual(mid.progress, { id: "patches", label: "应用补丁" });
  release();
  const done = await running;
  assert.equal(done.ok, true);
  assert.equal(done.state.progress, null);
  assert.equal((await readState({ engine: stub.module })).progress, null);
});

test("readState reports a missing host tree and an active surface", async () => {
  const stub = engineStub({
    core: {
      gatherState: async () => ({ ai_base: "", runtime: { source: "web" }, patches_applied: 0, patches_total: 0, effective: {} }),
    },
  });
  const missing = await readState({ engine: stub.module });
  assert.equal(missing.installed, false);
  assert.equal(missing.message, "missing-ai-base");

  const active = engineStub({
    core: {
      gatherState: async () => ({
        ai_base: HOST,
        runtime: { source: "unpacked" },
        patches_applied: 82,
        patches_pending: 0,
        patches_total: 82,
        effective: { effective: 82 },
      }),
    },
  });
  const state = await readState({ engine: active.module });
  assert.equal(state.pendingRestart, false);
  assert.equal(state.total, 82);
  assert.equal(state.message, "ready");
  assert.match(stateText(state), /已生效 82\/82/);
});

test("readState survives a throwing host probe", async () => {
  const stub = engineStub({
    core: {
      gatherState: async () => {
        throw new Error("probe failed");
      },
    },
  });
  const state = await readState({ engine: stub.module });
  assert.equal(state.ok, false);
  assert.equal(state.message, "state-failed");
  assert.equal(state.error, "probe failed");
});

test("restore reverts patches and shims through the same engine", async () => {
  const stub = engineStub();
  const result = await restore({ engine: stub.module });
  assert.equal(result.ok, true);
  assert.equal(result.reverted, 1);
  assert.equal(result.errors, 0);
  assert.equal(result.shims, 1);
  assert.match(restoreText(result), /回滚完成/);
  assert.ok(stub.calls.includes("revertAllHosts"));
  assert.ok(stub.calls.includes("revertAllShims"));
});

test("restore without an engine reports the reason", async () => {
  const engine = { loadEngine: async () => ({ ok: false, dir: "", version: "", patches: 0, missing: [], error: "engine missing" }) };
  const result = await restore({ engine });
  assert.equal(result.ok, false);
  assert.equal(result.error, "engine missing");
  assert.match(restoreText(result), /回滚失败：engine missing/);
});

test("activateText lists each step and the restart mode", () => {
  const text = activateText({
    ok: true,
    steps: [
      { id: "engine", label: "解析引擎", status: "ok", detail: "内置引擎 1.1.0 · 82 条补丁" },
      { id: "swap", label: "换包重启", status: "ok", detail: "已排队" },
    ],
    restart: { mode: "queued", detail: "已排队" },
    state: { effective: 82, total: 82 },
  });
  assert.match(text, /一键破甲完成/);
  assert.match(text, /✓ 解析引擎：内置引擎 1\.1\.0 · 82 条补丁/);
  assert.match(text, /重启：已排队/);
  assert.match(activateText({ ok: false, busy: true, steps: [] }), /已有一次执行/);
});
