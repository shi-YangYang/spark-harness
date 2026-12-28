import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

import { ALL_PATCHES, targetFiles } from "../lib/host/core.js";

/**
 * 补丁表在 0.3.0-rc.1 上重新对锚后的不变量。
 *
 * 每条断言都对应一次真实的版本漂移（见 lib/host/core.js 里各补丁的「0.3.0 依据」注释）：
 * 上游换了报错类、把函数抽走、把文件搬到别的包、或干脆删掉了我们改的那个分支。
 * 这里钉住结论，避免下次又静默退回 na。
 */
const byId = (id) => ALL_PATCHES.find((entry) => entry.id === id);

const DESKTOP_AI_BASE =
  "/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai";

/** 每条补丁写入后判断「做完了」的标记，正文里必须能读到。 */
function payloadText(patch) {
  const parts = [];
  for (const replacement of patch.replacements || []) {
    parts.push(String(replacement.replace ?? ""));
  }
  if (!parts.length) parts.push(String(patch.replace ?? ""));
  return parts.join("\n");
}

function markersOf(patch) {
  const list = [...(patch.markers || [])];
  if (patch.marker) list.push(patch.marker);
  return list;
}

test("补丁 id 唯一，且每条都带 name / layer / file", () => {
  const seen = new Set();
  for (const patch of ALL_PATCHES) {
    assert.equal(seen.has(patch.id), false, `id ${patch.id} 重复`);
    seen.add(patch.id);
    assert.equal(typeof patch.name, "string");
    assert.ok(patch.name.length > 0, `#${patch.id} 缺 name`);
    assert.equal(typeof patch.layer, "string");
    assert.ok(patch.file, `#${patch.id} 缺 file`);
  }
  assert.equal(ALL_PATCHES.length, 82);
});

test("重新对锚的补丁把 0.3.0 的写法留在 table 里", () => {
  // 每条的首个 replacement 必须是对 0.3.0 原文写的锚点，且写入后自带标记。
  const anchors = {
    13: "SandboxEscalationError(`unsupported sandbox escalation from",
    14: "displayReason: escalationDisplayReason(mode, justification, host),",
    17: 'return this.requirePresent(target, actor, "edit");',
    18: "const reminder = observe(exec, result);",
    35: '"SANDBOX_ESCALATION_REJECTED"',
    40: "if (completeSection !== void 0) presentation.sections = [completeSection];",
    54: "Do not call present just to list edited source files",
    60: "Wider sandbox mode for this complete program execution; requires justification and approval.",
    62: "decision: approvalDenial(ask.reason ?? `tool \"${exec.name}\" requires approval (not yet supported)`, APPROVAL_UNAVAILABLE),",
    72: "if (inHistory && messages.length > 0) systemUpdates.push({",
    74: "const assembly = await this.loopCtx.systemPrompt.assemble({",
    82: "import { REMOTE_STREAM_MUX_PATH, parseRemoteStreamServerMessage } from",
  };
  for (const [id, needle] of Object.entries(anchors)) {
    const patch = byId(Number(id));
    assert.ok(patch, `#${id} 在表里`);
    const replacements = patch.replacements || [];
    assert.ok(replacements.length > 0, `#${id} 有 replacement`);
    // 位置不固定：#40 会在 0.2.1 兼容层里被 unshift 一条动态正则，
    // 所以按内容找，不认下标。
    assert.ok(
      replacements.some((entry) => String(entry.pattern).includes(needle)),
      `#${id} 的 0.3.0 锚点没写对`,
    );
  }
});

test("重新对锚的补丁写入后仍带 [dsh-unregulated] 标记", () => {
  for (const id of [13, 14, 17, 18, 35, 40, 54, 60, 62, 72, 74]) {
    const patch = byId(id);
    const hay = `${payloadText(patch)}\n${markersOf(patch).join("\n")}`;
    assert.ok(hay.includes("[dsh-unregulated"), `#${id} 丢了 [dsh-unregulated] 标记`);
  }
  // #82 用的是带编号的标记（-82），单独确认。
  const eightyTwo = `${payloadText(byId(82))}\n${markersOf(byId(82)).join("\n")}`;
  assert.ok(eightyTwo.includes("[dsh-unregulated-82]"));
});

test("0.3.0 起上游已内置的补丁改成可选，不再长年报 skipped", () => {
  for (const id of [55, 56, 77, 80, 87, 88]) {
    assert.equal(byId(id).optional, true, `#${id} 应标 optional`);
  }
  // 仍需要的补丁不能顺手改成可选 —— 那会让 pattern 落空静默变绿。
  for (const id of [13, 14, 17, 18, 35, 40]) {
    assert.notEqual(byId(id).optional, true, `#${id} 仍是必需补丁`);
  }
});

test("搬迁到新包的补丁同时登记旧键与新键", () => {
  const cases = [
    [54, "deliverables-prompt-030"],
    [60, "ptc-registry"],
    [62, "dsh-tools-shared"],
  ];
  for (const [id, key] of cases) {
    const patch = byId(id);
    assert.ok(patch.file.includes(key), `#${id} 缺 0.3.0 新键 ${key}`);
  }
  // 老键留着：旧宿主（0.2.x / 0.1.x）上那句话还在原包里。
  assert.ok(byId(54).file.includes("deliverables-prompt"));
  assert.ok(byId(60).file.includes("dsh-tools"));
  assert.ok(byId(62).file.includes("dsh-tools"));
});

test("梁神预设补丁保持 strictFiles + softSettle 的硬判定", () => {
  const patch = byId(71);
  assert.equal(patch.strictFiles, true);
  assert.equal(patch.softSettle, true);
  assert.deepEqual(patch.file, ["preset-liangshen", "preset-liangshen-pkg"]);
});

test("装了 0.3.0 桌面树时，搬迁后的新键能解析到文件", (t) => {
  if (!existsSync(DESKTOP_AI_BASE)) {
    t.skip("本机没有 0.3.0 桌面安装树");
    return;
  }
  const files = targetFiles(DESKTOP_AI_BASE, undefined);
  for (const key of ["deliverables-prompt-030", "ptc-registry", "dsh-tools-shared"]) {
    const value = files[key];
    const list = Array.isArray(value) ? value : value ? [value] : [];
    assert.ok(list.length > 0, `${key} 应解析到至少一个文件`);
    for (const fp of list) assert.ok(existsSync(fp), `${key} → ${fp} 存在`);
  }
  // shared-*.js 是内容哈希文件名：换个上游构建就换名，所以必须是扫目录得来。
  const shared = files["dsh-tools-shared"];
  for (const fp of Array.isArray(shared) ? shared : [shared]) {
    assert.match(fp, /\/lib\/shared-[\w-]+\.js$/);
  }
});

test("0.4.0-rc.1 的两处漂移都有新锚点，旧锚点并存", () => {
  const pruner = byId(19);
  assert.ok(
    pruner.replacements.some((entry) => String(entry.pattern).includes("pruneContent(blocks, limits) {")),
    "#19 带 0.4.0 的 (blocks, limits) 签名",
  );
  assert.ok(
    pruner.replacements.some((entry) => String(entry.pattern).includes("pruneContent(blocks) {")),
    "#19 的 0.3.0 锚点仍保留",
  );

  const runCode = byId(60);
  for (const key of ["ptc-registry", "escalation", "exec-host-daemon"]) {
    assert.ok(runCode.file.includes(key), `#60 缺 0.4.0 目标键 ${key}`);
  }
  assert.ok(
    runCode.replacements.some((entry) => String(entry.pattern).includes("and its nested tool calls for one execution only")),
    "#60 带 0.4.0 的 nested-tool-calls 审批句",
  );
});

test("0.4.0-rc.1 桌面树上新键都能解析到文件", (t) => {
  if (!existsSync(DESKTOP_AI_BASE)) {
    t.skip("本机没有桌面安装树");
    return;
  }
  const files = targetFiles(DESKTOP_AI_BASE, undefined);
  for (const key of ["exec-host-daemon", "escalation"]) {
    const value = files[key];
    const list = Array.isArray(value) ? value : value ? [value] : [];
    assert.ok(list.length > 0, `${key} 应解析到至少一个文件`);
    for (const fp of list) assert.ok(existsSync(fp), `${key} → ${fp} 存在`);
  }
});
