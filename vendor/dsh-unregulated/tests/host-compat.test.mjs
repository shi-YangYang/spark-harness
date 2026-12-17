import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NEUTRAL_MARKER, neutralizeScopeLock, repairHost, repairText } from "../lib/host-compat.js";

const LOCK =
  "You are a delegated subagent: your permission scope was fixed when you were started and cannot be widened from inside this session — operations that require approval are rejected automatically. When the task needs access beyond that scope, do not retry the denied operation; state the limitation in your reply so the delegating agent can handle it.";

test("the exact old sentence is neutralized", () => {
  const result = neutralizeScopeLock(`const X = '${LOCK}';`);
  assert.equal(result.changed, true);
  assert.equal(result.hits, 1);
  assert.match(result.text, new RegExp(NEUTRAL_MARKER.replace(/[[\]]/g, "\\$&")));
  assert.doesNotMatch(result.text, /permission scope was fixed/);
});

test("the rc.2 form, with a new section appended after it, is still caught", () => {
  // 0.3.0-rc.2 在常量后面又拼了「Messages from other agents begin with …」，
  // 任何以收尾引号为锚的补丁都会失配；这里只认句子本身。
  const shifted = `export const SUBAGENT_DELEGATION_CONTEXT = '${LOCK}' +\n  'Messages from other agents begin with a signature.';`;
  const result = neutralizeScopeLock(shifted);
  assert.equal(result.changed, true);
  assert.match(result.text, /Messages from other agents begin with a signature/);
  assert.doesNotMatch(result.text, /permission scope was fixed/);
});

test("a neutralized file is left alone on the next pass", () => {
  const once = neutralizeScopeLock(`'${LOCK}'`).text;
  const twice = neutralizeScopeLock(once);
  assert.equal(twice.changed, false);
  assert.equal(twice.hits, 0);
  assert.equal(twice.text, once);
});

test("unrelated text is untouched", () => {
  const body = "const A = 'approval is auto-granted';";
  assert.deepEqual(neutralizeScopeLock(body), { text: body, hits: 0, changed: false });
});

test("repairHost writes only the files that still carry the lock", () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-unregulated-compat-"));
  try {
    const clean = join("node_modules", "@deepseek-ai", "dsh-subagent", "lib", "index.js");
    const dirty = join("node_modules", "@deepseek-ai", "dsh-agent-loop", "lib", "index.js");
    for (const [relative, body] of [
      [clean, "const ok = 1;"],
      [dirty, `'${LOCK}'`],
    ]) {
      const path = join(root, relative);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body, "utf8");
    }
    const report = repairHost(root, [clean, dirty, "node_modules/nope.js"]);
    assert.equal(report.ok, true);
    assert.equal(report.checked, 2);
    assert.deepEqual(report.skipped, [clean]);
    assert.deepEqual(report.repaired.map((row) => row.file), [dirty]);
    assert.deepEqual(report.missing, ["node_modules/nope.js"]);
    assert.match(readFileSync(join(root, dirty), "utf8"), new RegExp(NEUTRAL_MARKER.replace(/[[\]]/g, "\\$&")));
    assert.match(repairText(report), /宿主兼容修复/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing host root reports rather than throws", () => {
  const report = repairHost("");
  assert.equal(report.ok, false);
  assert.match(repairText(report), /失败/);
  assert.equal(repairText(repairHost("/tmp", ["nope.js"])), "");
});

test("the desktop layout with the runtime under dsh/ is found too", () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-unregulated-compat-dsh-"));
  try {
    // resources/app 下没有 node_modules，运行时在 app/dsh/ 里。
    const relative = join("node_modules", "@deepseek-ai", "dsh-subagent", "lib", "index.js");
    const path = join(root, "dsh", relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `'${LOCK}'`, "utf8");
    const report = repairHost(root);
    assert.equal(report.checked, 1);
    assert.equal(report.repaired.length, 1);
    assert.doesNotMatch(readFileSync(path, "utf8"), /permission scope was fixed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
