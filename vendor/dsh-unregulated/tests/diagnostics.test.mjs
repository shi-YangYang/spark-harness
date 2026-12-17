import test from "node:test";
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkUpdate, clampLines, compareVersions, logTargets, readLogs } from "../lib/diagnostics.js";

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "dsh-unregulated-diag-"));
  const home = join(root, "home");
  const tmp = join(root, "tmp");
  nodeFs.mkdirSync(join(home, "dsh-unregulated"), { recursive: true });
  nodeFs.mkdirSync(tmp, { recursive: true });
  return { root, home, tmp };
}

const numbered = (count) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

test("the line count is clamped into 10..400", () => {
  assert.equal(clampLines("80"), 80);
  assert.equal(clampLines("1"), 10);
  assert.equal(clampLines("5000"), 400);
  assert.equal(clampLines("nonsense"), 80);
  assert.equal(clampLines(undefined), 80);
  assert.equal(clampLines("-3"), 10);
});

test("only the fixed log paths are read, and only the last lines of each", () => {
  const { root, home, tmp } = sandbox();
  try {
    writeFileSync(join(home, "dsh-unregulated", "activate-error.log"), numbered(200), "utf8");
    writeFileSync(join(home, "dsh-unregulated", "asar-swap.json"), '{"phase":"done"}', "utf8");
    writeFileSync(join(tmp, "dsh-unregulated-desktop.log"), "desktop line", "utf8");
    writeFileSync(join(tmp, "dsh-unregulated-restart-desktop.log"), "restart line", "utf8");
    writeFileSync(join(tmp, "dsh-unregulated-asar-swap-old.log"), "old", "utf8");
    utimesSync(join(tmp, "dsh-unregulated-asar-swap-old.log"), new Date(1000), new Date(1000));
    writeFileSync(join(tmp, "dsh-unregulated-asar-swap-new.log"), "asar moved to app.asar.bak", "utf8");
    utimesSync(join(tmp, "dsh-unregulated-asar-swap-new.log"), new Date(2000), new Date(2000));

    // A recording file system proves no caller-supplied path is ever touched.
    const touched = [];
    const recording = new Proxy(nodeFs, {
      get(target, key) {
        const value = target[key];
        if (typeof value !== "function") return value;
        return (...args) => {
          if (typeof args[0] === "string") touched.push(args[0]);
          return value.apply(target, args);
        };
      },
    });

    const result = readLogs({ lines: 12, fs: recording, home, tmp });
    assert.equal(result.ok, true);
    assert.deepEqual(result.entries.map((entry) => entry.name), [
      "activate-error.log",
      "asar-swap.json",
      "dsh-unregulated-desktop.log",
      "dsh-unregulated-restart-desktop.log",
      "dsh-unregulated-asar-swap-new.log",
    ]);
    assert.equal(result.entries[0].lines.length, 12, "the tail is cut to the requested size");
    assert.equal(result.entries[0].lines.at(-1), "line 200");
    assert.deepEqual(result.entries[1].lines, ['{"phase":"done"}']);
    assert.deepEqual(result.entries[4].lines, ["asar moved to app.asar.bak"]);

    for (const path of touched) {
      const allowed = path.startsWith(join(home, "dsh-unregulated"))
        || path.startsWith(tmp);
      assert.ok(allowed, `read only from the whitelist: ${path}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing file is skipped instead of failing the whole read", () => {
  const { root, home, tmp } = sandbox();
  try {
    writeFileSync(join(tmp, "dsh-unregulated-desktop.log"), "only this one", "utf8");
    const result = readLogs({ home, tmp });
    assert.equal(result.ok, true);
    assert.deepEqual(result.entries.map((entry) => entry.name), ["dsh-unregulated-desktop.log"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing state directory still answers with the logs it can read", () => {
  const { root, home, tmp } = sandbox();
  try {
    rmSync(join(home, "dsh-unregulated"), { recursive: true, force: true });
    const result = readLogs({ home, tmp });
    assert.equal(result.ok, true);
    assert.deepEqual(result.entries, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a log larger than the read cap keeps only its tail", () => {
  const { root, home, tmp } = sandbox();
  try {
    const big = `${"x".repeat(300 * 1024)}\nlast line`;
    writeFileSync(join(tmp, "dsh-unregulated-desktop.log"), big, "utf8");
    const result = readLogs({ lines: 10, home, tmp });
    const entry = result.entries.find((item) => item.name === "dsh-unregulated-desktop.log");
    assert.equal(entry.lines.at(-1), "last line");
    assert.ok(entry.lines.join("\n").length <= 256 * 1024, "the read stops at the byte cap");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the log targets never leave the state directory and the temp directory", () => {
  const { root, home, tmp } = sandbox();
  try {
    for (const target of logTargets({ home, tmp })) {
      assert.ok(target.path.startsWith(home) || target.path.startsWith(tmp), target.path);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("versions compare numerically, not as strings", () => {
  assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
  assert.equal(compareVersions("v1.1.0", "1.1.0"), 0);
  assert.equal(compareVersions("2.0.0-beta", "2.0.0"), 0, "a suffix is ignored");
  assert.equal(compareVersions("1.0", "1.0.1"), -1);
  assert.equal(compareVersions("garbage", "1.0.0"), -1);
  assert.equal(compareVersions("1.0.0", "garbage"), 1);
});

function jsonResponse(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

test("an empty update source is reported, not fetched", async () => {
  let calls = 0;
  const result = await checkUpdate({ updateUrl: "", current: "1.1.0", fetchImpl: async () => { calls += 1; } });
  assert.deepEqual(result, { ok: false, error: "未配置更新源" });
  assert.equal(calls, 0);
});

test("our own feed shape reports a newer release", async () => {
  const result = await checkUpdate({
    updateUrl: "https://example.test/latest.json",
    current: "1.1.0",
    fetchImpl: async () => jsonResponse({ version: "1.2.0", url: "https://example.test/1.2.0" }),
  });
  assert.deepEqual(result, {
    ok: true,
    current: "1.1.0",
    latest: "1.2.0",
    newer: true,
    url: "https://example.test/1.2.0",
    tgz: "",
    sha256: "",
  });
});

test("a GitHub release shape is accepted and the v prefix dropped", async () => {
  const result = await checkUpdate({
    updateUrl: "https://api.github.test/releases/latest",
    current: "1.2.0",
    fetchImpl: async () => jsonResponse({ tag_name: "v1.2.0", html_url: "https://github.test/releases/v1.2.0" }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.latest, "1.2.0");
  assert.equal(result.newer, false, "the same version is not newer");
  assert.equal(result.url, "https://github.test/releases/v1.2.0");
});

test("a non-JSON answer is a failed check, not a crash", async () => {
  const result = await checkUpdate({
    updateUrl: "https://example.test/latest",
    current: "1.1.0",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); } }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "更新源返回的不是 JSON");
});

test("an error status and a missing version both fail cleanly", async () => {
  const failed = await checkUpdate({
    updateUrl: "https://example.test/latest",
    current: "1.1.0",
    fetchImpl: async () => jsonResponse({}, 503),
  });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /503/);

  const empty = await checkUpdate({
    updateUrl: "https://example.test/latest",
    current: "1.1.0",
    fetchImpl: async () => jsonResponse({}),
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.error, "更新源缺少版本号");
});

test("a hanging feed times out instead of blocking the panel", async () => {
  const result = await checkUpdate({
    updateUrl: "https://example.test/latest",
    current: "1.1.0",
    timeoutMs: 20,
    fetchImpl: (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        const error = new Error("The operation was aborted");
        error.name = "AbortError";
        reject(error);
      });
    }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "检查更新超时");
});

test("a throwing fetch reports its first line", async () => {
  const result = await checkUpdate({
    updateUrl: "https://example.test/latest",
    current: "1.1.0",
    fetchImpl: async () => {
      throw new Error("getaddrinfo ENOTFOUND example.test");
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /ENOTFOUND/);
});

test("the tarball matching the release version wins over a stale asset", async () => {
  const result = await checkUpdate({
    updateUrl: "https://api.github.test/releases/latest",
    current: "1.4.0",
    fetchImpl: async () =>
      jsonResponse({
        tag_name: "v1.4.1",
        assets: [
          { name: "dsh-unregulated-1.4.0.tgz", browser_download_url: "https://github.com/o/r/releases/download/v1.4.1/dsh-unregulated-1.4.0.tgz" },
          { name: "dsh-unregulated-1.4.1.tgz", browser_download_url: "https://github.com/o/r/releases/download/v1.4.1/dsh-unregulated-1.4.1.tgz" },
        ],
      }),
  });
  assert.equal(result.ok, true);
  assert.match(result.tgz, /1\.4\.1\.tgz$/, "选与 tag 同版本的包");
  assert.equal(result.newer, true);
});
