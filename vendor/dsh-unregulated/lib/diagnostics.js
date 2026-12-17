/**
 * Read-only diagnostics for the settings panel: the tail of the fixed log files
 * this plugin writes, and one update check against a configured feed. Nothing
 * here accepts a caller-supplied path, and nothing writes.
 *
 * @module dsh-unregulated/diagnostics
 */
import * as nodeFs from "node:fs";
import { homedir, tmpdir as osTmpdir } from "node:os";
import { basename, join } from "node:path";

/** Hard cap on how much of one file is read; a log line is never worth more. */
const MAX_BYTES = 256 * 1024;
const MIN_LINES = 10;
const MAX_LINES = 400;
/** Default tail length the panel asks for. */
export const DEFAULT_LINES = 80;

/**
 * Clamp a requested line count into 10..400.
 * @param value - query value, number, or anything else.
 * @returns a whole number inside the window.
 */
export function clampLines(value) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_LINES;
  return Math.min(MAX_LINES, Math.max(MIN_LINES, parsed));
}

/** `$DSH_HOME`, defaulting to `~/.dsh` like the rest of the plugin. */
export function dshHome() {
  const fromEnv = String(process.env.DSH_HOME || "").trim();
  return fromEnv || join(homedir(), ".dsh");
}

/**
 * The only paths `readLogs` is allowed to touch, in display order: the plugin's
 * own state directory, then the two tmp logs the restart helper writes, then
 * the newest archive-swap log.
 * @param options.fs - file system used for the directory listing.
 * @param options.home - `$DSH_HOME`.
 * @param options.tmp - temp directory.
 * @returns `[{ name, path }]`, newest swap log last when one exists.
 */
export function logTargets({ fs = nodeFs, home = dshHome(), tmp = osTmpdir() } = {}) {
  const stateDir = join(home, "dsh-unregulated");
  const targets = [
    { name: "activate-error.log", path: join(stateDir, "activate-error.log") },
    { name: "asar-swap.json", path: join(stateDir, "asar-swap.json") },
    { name: "dsh-unregulated-desktop.log", path: join(tmp, "dsh-unregulated-desktop.log") },
    { name: "dsh-unregulated-restart-desktop.log", path: join(tmp, "dsh-unregulated-restart-desktop.log") },
  ];
  const newest = newestSwapLog({ fs, tmp });
  if (newest) targets.push({ name: basename(newest), path: newest });
  return targets;
}

/** The most recently modified `dsh-unregulated-asar-swap-*.log` in tmp, or "". */
function newestSwapLog({ fs, tmp }) {
  let names = [];
  try {
    names = fs.readdirSync(tmp);
  } catch {
    return "";
  }
  let best = "";
  let bestMs = -1;
  for (const name of names) {
    if (!/^dsh-unregulated-asar-swap-.+\.log$/.test(name)) continue;
    const path = join(tmp, name);
    try {
      const stat = fs.statSync(path);
      if (!stat.isFile()) continue;
      if (stat.mtimeMs > bestMs) {
        bestMs = stat.mtimeMs;
        best = path;
      }
    } catch {
      // A vanished or unreadable candidate is skipped, not fatal.
    }
  }
  return best;
}

/** The last `maxBytes` of a file as text, so one huge log cannot stall the panel. */
function readTail(path, maxBytes, fs) {
  const size = fs.statSync(path).size;
  if (size <= maxBytes) return fs.readFileSync(path, "utf8");
  const fd = fs.openSync(path, "r");
  try {
    const length = maxBytes;
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/** The last `count` lines, without a trailing blank from a final newline. */
function tailLines(text, count) {
  const all = String(text || "").split("\n");
  if (all.length > 0 && all[all.length - 1] === "") all.pop();
  return all.slice(-count);
}

/**
 * Read the tail of every log file that exists.
 * @param options.lines - requested tail length, clamped to 10..400.
 * @param options.fs - injected file system, for tests.
 * @param options.home - injected `$DSH_HOME`.
 * @param options.tmp - injected temp directory.
 * @returns `{ ok, entries: [{ name, path, lines }] }`; missing files are skipped.
 */
export function readLogs({ lines = DEFAULT_LINES, fs = nodeFs, home = dshHome(), tmp = osTmpdir() } = {}) {
  const count = clampLines(lines);
  const entries = [];
  for (const target of logTargets({ fs, home, tmp })) {
    let text;
    try {
      text = readTail(target.path, MAX_BYTES, fs);
    } catch {
      continue;
    }
    entries.push({ name: target.name, path: target.path, lines: tailLines(text, count) });
  }
  return { ok: true, entries };
}

/**
 * Compare two dotted versions, ignoring a leading `v` and any `-`/`+` suffix.
 * @returns `-1`, `0` or `1`; a version that cannot be parsed counts as oldest.
 */
export function compareVersions(left, right) {
  const parse = (value) => {
    const parts = String(value || "")
      .trim()
      .replace(/^v/i, "")
      .split(/[.+-]/)
      .slice(0, 3)
      .map((part) => Number.parseInt(part, 10));
    if (parts.length === 0 || parts.some((part) => !Number.isFinite(part))) return null;
    while (parts.length < 3) parts.push(0);
    return parts;
  };
  const a = parse(left);
  const b = parse(right);
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

/**
 * `{ version, url, tgz, sha256 }` from either our own feed shape or a GitHub
 * release. `tgz` is the installable asset the self-update button needs; `url`
 * stays the human-facing page.
 */
function normalizeFeed(payload) {
  const raw = payload && typeof payload === "object" ? payload : {};
  const version = String(raw.version || raw.tag_name || "").trim().replace(/^v/i, "");
  // GitHub sets both: `url` is the API endpoint, `html_url` the page a user
  // should open. Prefer the page.
  const url = String(raw.html_url || raw.url || "").trim();
  const assets = Array.isArray(raw.assets) ? raw.assets : [];
  const tarballs = assets.filter((entry) => /\.tgz$/i.test(String(entry?.name || entry?.browser_download_url || "")));
  // 附件里可能残留同名旧包（同一条 release 被重复推送 tag 时就会出现）。
  // 优选取名字里带当前版本号的那个，避免把上一个版本当成新版本装下去。
  const named = version ? tarballs.find((entry) => String(entry?.name || entry?.browser_download_url || "").includes(version)) : null;
  const asset = named || tarballs[0];
  const tgz = String(asset?.browser_download_url || raw.tgz || raw.download || "").trim();
  // GitHub 的 SHA256SUMS 只是一个附件；有的 feed 直接给 sha256 字段。
  const sha256 = String(raw.sha256 || raw.digest || "").trim().replace(/^sha256:/i, "");
  return { version, url, tgz, sha256 };
}

/**
 * Ask the configured feed whether a newer release exists. Read-only: it never
 * downloads or installs anything.
 * @param options.updateUrl - feed URL; empty means the feature is off.
 * @param options.current - version this bundle runs.
 * @param options.fetchImpl - fetch implementation, for tests.
 * @param options.timeoutMs - abort after this long.
 * @returns `{ ok, current, latest, newer, url }` or `{ ok: false, error }`.
 */
export async function checkUpdate({ updateUrl = "", current = "", fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
  const url = String(updateUrl || "").trim();
  if (!url) return { ok: false, error: "未配置更新源" };
  if (typeof fetchImpl !== "function") return { ok: false, error: "当前运行时没有 fetch" };
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer = null;
  if (controller) timer = setTimeout(() => controller.abort(), Math.max(1, Number(timeoutMs) || 6000));
  try {
    const response = await fetchImpl(url, {
      headers: { accept: "application/json" },
      signal: controller ? controller.signal : undefined,
    });
    if (!response?.ok) {
      const status = response?.status;
      // GitHub answers 404 until the repository or its first release exists.
      if (status === 404) return { ok: false, error: "尚未发布：仓库或 release 不存在" };
      if (status === 403) return { ok: false, error: "更新源返回 403（可能是 API 限流）" };
      return { ok: false, error: `更新源返回 ${status ?? "错误"}` };
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, error: "更新源返回的不是 JSON" };
    }
    const feed = normalizeFeed(payload);
    if (!feed.version) return { ok: false, error: "更新源缺少版本号" };
    return {
      ok: true,
      current: String(current || ""),
      latest: feed.version,
      newer: compareVersions(feed.version, current) > 0,
      url: feed.url,
      tgz: feed.tgz,
      sha256: feed.sha256,
    };
  } catch (error) {
    const name = String(error?.name || "");
    if (name === "AbortError" || /abort/i.test(String(error?.message || ""))) {
      return { ok: false, error: "检查更新超时" };
    }
    return { ok: false, error: String(error?.message || error) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
