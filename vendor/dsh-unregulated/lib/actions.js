/**
 * The one implementation of the three operations: read the current state, run
 * the full activation, and revert. The HTTP routes and the agent tools both
 * call these functions, so the button and the agent cannot drift apart.
 *
 * @module dsh-unregulated/actions
 */
import { appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as patchEngine from "./engine.js";
import { installHungPrompt, isPromptEnabled, readPrompt, setPromptEnabled } from "./prompt.js";

/** Failure trail: the step, the message, and the stack, so a failed run is diagnosable. */
function logFailure(step, error) {
  try {
    const home = process.env.DSH_HOME || join(homedir(), ".dsh");
    appendFileSync(
      join(home, "dsh-unregulated", "activate-error.log"),
      `${new Date().toISOString()} step=${step}\n${String(error?.stack || error)}\n\n`,
      "utf8",
    );
  } catch {
    // The run already failed; a missing log must not hide the original error.
  }
}

const STEP_LABELS = {
  engine: "解析引擎",
  locate: "定位宿主",
  patches: "应用补丁",
  shims: "写入命令包装",
  prompt: "注入提示词",
  swap: "换包重启",
  report: "汇总状态",
  archive: "还原归档",
  restart: "重启宿主",
};

const MESSAGES = {
  "engine-missing": "引擎不可用",
  "missing-ai-base": "未找到宿主",
  "pending-restart": "待重启",
  ready: "已生效",
  inactive: "未生效",
  "state-failed": "读取状态失败",
};

const RESTARTS = {
  queued: "已排队：换走 app.asar 后自动重启桌面宿主",
  manual: "需要手动重启 DSH 后生效",
  none: "未触发",
};

let running = false;
/** Step in flight, so the polled state can name it while a run is going. */
let runProgress = null;

/** @returns `{ id, label }` for the step in flight, or `null` between runs. */
function progressSnapshot() {
  return runProgress ? { id: runProgress.id, label: runProgress.label } : null;
}

function messageOf(error) {
  return String(error?.message || error);
}

function promptInfo() {
  const prompt = readPrompt();
  return { ok: prompt.ok, bytes: prompt.bytes, path: prompt.path, enabled: isPromptEnabled() };
}

/**
 * Snapshot the button: host, patch tallies, restart need, and engine health.
 * `total` is the denominator the button shows: applied + pending. Patches the
 * engine skips (skipped / missing_file / off) never become applied, so they are
 * not part of it.
 * @param options.engine - engine module; overridden by tests.
 */
export async function readState({ engine = patchEngine } = {}) {
  const loaded = await engine.loadEngine();
  const engineInfo = { ok: loaded.ok, version: loaded.version, patches: loaded.patches, missing: loaded.missing };
  const state = {
    ok: false, installed: false, runtime: "unknown",
    applied: 0, pending: 0, total: 0, effective: 0,
    pendingRestart: false, needsSwap: false, message: "engine-missing",
    progress: progressSnapshot(),
    engine: engineInfo, prompt: promptInfo(),
  };
  if (!loaded.ok) return state;

  const core = loaded.core;
  let gathered;
  let asarPresent;
  try {
    gathered = await core.gatherState();
    asarPresent = core.desktopAsarStillSealed();
  } catch (error) {
    return { ...state, message: "state-failed", error: messageOf(error) };
  }

  const applied = Number(gathered.patches_applied || 0);
  const pending = Number(gathered.patches_pending || 0);
  const installed = Boolean(gathered.ai_base);
  const source = String(gathered.runtime?.source || "unknown");
  // Two different waits used to share one word. Whether the *running process*
  // still loads the archive is what makes a restart necessary at all; whether
  // the archive file is still on disk decides what the click has to do:
  //   archive present -> the patches cannot take effect by restarting alone,
  //                      the click has to swap the archive first (`needsSwap`)
  //   archive gone    -> the swap already happened, the click only relaunches
  //                      (`pendingRestart`)
  const sealed = source === "sealed" || (source === "unknown" && asarPresent);
  const pendingRestart = sealed && !asarPresent && applied > 0;
  const needsSwap = sealed && asarPresent && applied > 0;
  return {
    ...state,
    ok: true,
    installed,
    runtime: source,
    applied, pending, total: applied + pending,
    effective: Number(gathered.effective?.effective || 0),
    pendingRestart,
    needsSwap,
    message: !installed
      ? "missing-ai-base"
      : pendingRestart
        ? "pending-restart"
        : needsSwap
          ? "inactive"
          : !sealed && pending === 0 && applied > 0
            ? "ready"
            : "inactive",
    progress: progressSnapshot(),
  };
}

/**
 * Unpack, patch, shim, inject, then swap and restart. Steps run in a fixed
 * order and the first failure stops the rest.
 * @param options.ctx - Host context handed to the restart handoff.
 * @param options.engine - engine module; overridden by tests.
 */
export async function activate({ ctx, engine = patchEngine } = {}) {
  if (running) return { ok: false, busy: true, steps: [] };
  running = true;
  const steps = [];
  let current = "engine";
  const mark = (id) => {
    current = id;
    runProgress = { id, label: STEP_LABELS[id] };
  };
  const stop = async (id, detail) => {
    steps.push({ id, label: STEP_LABELS[id], status: "failed", detail });
    return { ok: false, steps, restart: { mode: "none", detail: "" }, state: await readState({ engine }) };
  };
  try {
    mark("engine");
    const loaded = await engine.loadEngine();
    if (!loaded.ok) return await stop("engine", loaded.error);
    const core = loaded.core;
    const engineDetail = `内置引擎 ${loaded.version} · ${loaded.patches} 条补丁`;
    steps.push({ id: "engine", label: STEP_LABELS.engine, status: "ok", detail: engineDetail });

    mark("locate");
    core.applyRuntimeEnv();
    core.clearDesktopLocateCache();
    core.sanitizeDesktopCommandRuntimes();
    const located = await core.resolveOfficialAiBase(core.findAiBase(), { forApply: true });
    if (!located?.aiBase) return await stop("locate", core.missingAiBaseMessage());
    const where = located.extracted ? `${located.aiBase}（已解包）` : located.aiBase;
    steps.push({ id: "locate", label: STEP_LABELS.locate, status: "ok", detail: where });

    mark("patches");
    const applied = await core.applyPatchesAllHosts(core.ALL_PATCHES, { preserveClientBundles: false, forApply: true });
    const summary = core.summarizeApplyReport(applied.report);
    const failed = summary.failed.length;
    const partial = failed > 0;
    const patchDetail = `applied ${summary.applied} · already ${summary.already} · failed ${failed}`;
    steps.push({ id: "patches", label: STEP_LABELS.patches, status: "ok", detail: patchDetail });

    mark("shims");
    const shims = await core.patchAllShims();
    steps.push({ id: "shims", label: STEP_LABELS.shims, status: "ok", detail: `${Object.keys(shims || {}).length} 个目录` });

    mark("prompt");
    const prompt = readPrompt();
    if (!prompt.ok) return await stop("prompt", prompt.reason === "empty" ? "提示词正文为空" : `缺少提示词文件：${prompt.path}`);
    // A run is the "on" switch: the panel may have turned the prompt off, and a
    // click has to bring it back before the body is published.
    setPromptEnabled(true);
    installHungPrompt(prompt.text);
    steps.push({ id: "prompt", label: STEP_LABELS.prompt, status: "ok", detail: `${prompt.bytes} 字节` });

    mark("swap");
    const runtime = core.runtimeInfo();
    let restart;
    if (runtime.source === "web") {
      restart = { mode: "manual", detail: "web 宿主没有归档层：重启后生效" };
    } else if (core.desktopAsarStillSealed()) {
      const swapped = core.restartSealedDesktopIfNeeded({ ctx, reason: "dsh-unregulated-oneclick" });
      restart = swapped?.needed
        ? {
            mode: "queued",
            detail: swapped.renamed
              ? "已换包：归档已移走，桌面宿主重启后从 resources/app 加载"
              : "排队换包：归档暂时没移走，助手退出后重试",
          }
        : { mode: "manual", detail: "归档已换走：重启后生效" };
    } else {
      // The archive is already gone, so a restart is the only step left: the
      // click relaunches instead of doing nothing visible.
      const relaunched = core.relaunchDesktop({ ctx, reason: "dsh-unregulated-oneclick" });
      restart = relaunched?.relaunched
        ? { mode: "queued", detail: "归档已换走：正在重启桌面宿主" }
        : { mode: "manual", detail: "归档已换走：重启 DSH 后生效" };
    }
    steps.push({ id: "swap", label: STEP_LABELS.swap, status: "ok", detail: restart.detail });

    mark("report");
    // A finished run names no step: the snapshot below is the outcome.
    runProgress = null;
    const state = await readState({ engine });
    const reportDetail = `applied ${summary.applied} · already ${summary.already} · failed ${failed} · 已生效 ${state.effective}/${state.total}`;
    steps.push({ id: "report", label: STEP_LABELS.report, status: "ok", detail: reportDetail });
    return { ok: true, partial, failed, steps, restart, state };
  } catch (error) {
    // A throwing engine call (permission, corrupt archive, failed write) stops
    // the run at the step in flight, like a returned failure does.
    logFailure(current, error);
    return await stop(current, String(error?.message || error));
  } finally {
    running = false;
    runProgress = null;
  }
}

/** One line for the archive step: every non-failure reason says why nothing moved. */
function archiveDetail(result) {
  if (!result) return "未还原（没有返回值）";
  if (result.restored) return `已还原 ${result.path}`;
  if (result.reason === "already") return "归档已存在，无需还原";
  if (result.reason === "no-backup") return "找不到 app.asar.bak，未还原";
  if (result.reason === "no-archive") return "没有归档层，跳过";
  if (result.reason === "rename-failed") return `改名失败：${result.error || "未知原因"}`;
  return String(result.reason || "未还原");
}

/**
 * Close the unregulated state: revert every patch and shim, put the original
 * archive back, switch the prompt off, then relaunch so the host boots from the
 * sealed install again. Shares the run gate with {@link activate}.
 * @param options.ctx - Host context handed to the restart handoff.
 * @param options.engine - engine module; overridden by tests.
 */
export async function deactivate({ ctx, engine = patchEngine } = {}) {
  if (running) return { ok: false, busy: true, steps: [] };
  running = true;
  const steps = [];
  let current = "engine";
  const mark = (id) => {
    current = id;
    runProgress = { id, label: STEP_LABELS[id] };
  };
  const stop = async (id, detail) => {
    steps.push({ id, label: STEP_LABELS[id], status: "failed", detail });
    return { ok: false, steps, restart: { mode: "none", detail: "" }, state: await readState({ engine }) };
  };
  try {
    mark("engine");
    const loaded = await engine.loadEngine();
    if (!loaded.ok) return await stop("engine", loaded.error);
    const core = loaded.core;
    steps.push({ id: "engine", label: STEP_LABELS.engine, status: "ok", detail: `内置引擎 ${loaded.version} · ${loaded.patches} 条补丁` });

    mark("patches");
    const hosts = await core.revertAllHosts();
    steps.push({
      id: "patches",
      label: STEP_LABELS.patches,
      status: "ok",
      detail: `reverted ${hosts.reverted.length} · errors ${hosts.errors.length}`,
    });

    mark("shims");
    const shims = await core.revertAllShims();
    steps.push({ id: "shims", label: STEP_LABELS.shims, status: "ok", detail: `${Object.keys(shims || {}).length} 个目录` });

    mark("archive");
    const archive = core.restoreSealedArchive({ ctx });
    if (archive?.reason === "rename-failed") return await stop("archive", archiveDetail(archive));
    steps.push({ id: "archive", label: STEP_LABELS.archive, status: "ok", detail: archiveDetail(archive) });

    mark("prompt");
    const prompt = setPromptEnabled(false);
    if (!prompt.ok) return await stop("prompt", prompt.error);
    steps.push({ id: "prompt", label: STEP_LABELS.prompt, status: "ok", detail: "提示词已关闭" });

    mark("restart");
    const relaunched = core.relaunchDesktop({ ctx, reason: "dsh-unregulated-close" });
    const restart = relaunched?.relaunched
      ? { mode: "queued", detail: "正在重启桌面宿主，重启后回到原版" }
      : { mode: "manual", detail: "重启 DSH 后回到原版" };
    steps.push({ id: "restart", label: STEP_LABELS.restart, status: "ok", detail: restart.detail });

    // A finished run names no step: the snapshot below is the outcome.
    runProgress = null;
    const state = await readState({ engine });
    return { ok: true, steps, restart, state };
  } catch (error) {
    return await stop(current, messageOf(error));
  } finally {
    running = false;
    runProgress = null;
  }
}

/**
 * Revert every patch and command shim the engine wrote.
 * @param options.engine - engine module; overridden by tests.
 */
export async function restore({ engine = patchEngine } = {}) {
  const loaded = await engine.loadEngine();
  if (!loaded.ok) {
    return { ok: false, error: loaded.error, reverted: 0, errors: 0, shims: 0, state: await readState({ engine }) };
  }
  const core = loaded.core;
  const hosts = await core.revertAllHosts();
  const shims = await core.revertAllShims();
  return {
    ok: true,
    reverted: hosts.reverted.length,
    errors: hosts.errors.length,
    shims: Object.keys(shims || {}).length,
    state: await readState({ engine }),
  };
}

/** Text form of {@link readState} for the `unregulated_status` tool. */
export function stateText(state) {
  const engineLine = state.engine.ok
    ? `内置引擎 ${state.engine.version} · ${state.engine.patches} 条补丁`
    : `不可用（${state.engine.missing.join("、") || "内置引擎导入失败"}）`;
  const lines = [
    `一键破甲状态：${MESSAGES[state.message] || state.message}`,
    `宿主：${state.installed ? state.runtime : "未找到"}`,
    `补丁：已生效 ${state.effective}/${state.total}，已应用 ${state.applied}，待打 ${state.pending}`,
    `引擎：${engineLine}`,
    `提示词：${state.prompt.ok ? `${state.prompt.bytes} 字节` : "缺失"}`,
  ];
  if (state.pendingRestart) lines.push("重启 DSH 后补丁才进入当前进程。");
  return lines.join("\n");
}

/** Text form of {@link activate} for the `unregulated_activate` tool. */
export function activateText(result) {
  if (result.busy) return "一键破甲：已有一次执行在进行中，等它结束后再试。";
  const headline = result.ok ? (result.partial ? "一键破甲完成，部分补丁未命中锚点" : "一键破甲完成") : "一键破甲失败";
  const lines = [headline];
  for (const step of result.steps) {
    lines.push(`${step.status === "ok" ? "✓" : "✗"} ${step.label}：${step.detail}`);
  }
  if (result.restart?.mode) lines.push(`重启：${RESTARTS[result.restart.mode]}`);
  if (result.state) lines.push(`当前：已生效 ${result.state.effective}/${result.state.total}`);
  return lines.join("\n");
}

/** Text form of {@link restore} for the `unregulated_restore` tool. */
export function restoreText(result) {
  if (!result.ok) return `回滚失败：${result.error}`;
  return `回滚完成：reverted ${result.reverted} · errors ${result.errors} · shim 目录 ${result.shims}。重启 DSH 后生效。`;
}
