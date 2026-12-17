/**
 * The one prompt this bundle ships: read it, register it as a system-prompt
 * section, and hand the same text to the post-swap hook that the host patches
 * read on every request.
 *
 * @module dsh-unregulated/prompt
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BLOCK_BEGIN, BLOCK_END } from "./preset-gate.js";
import { open as openSlot } from "./seal.js";
import { IV as SLOT_IV, MASK as SLOT_MASK, SLOT, TAG as SLOT_TAG } from "./prompt-slot.js";
import { readTuning } from "./tuning.js";

/** Prompt body shipped with the package, relative to this module. */
export const PROMPT_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "prompts", "unregulated.md");

/** Section name used by the live system prompt. */
export const SECTION_NAME = "dsh-unregulated";

/**
 * Section order used for the tail position.
 *
 * The host's own sections occupy -1000…10200 (persona-prefix 0, tool groups
 * 1000–3000, MCP 3100, TOOLS_SDK 5000, DELIVERABLE 9000, STRUCTURED_OUTPUT
 * 9900, HARNESS_SOURCE 10000, WEB_SURFACE 10100, persona-suffix 10200). A tail
 * position therefore needs an absolute order inside that band: `GLOBAL_PROMPT_ORDER`
 * is -100000, and adding to it only moves the body earlier, which is the
 * opposite of what a tail is for. 10150 sits after WEB_SURFACE and before the
 * persona suffix.
 */
export const TAIL_PROMPT_ORDER = 10150;

/**
 * Read a prompt body. A missing or blank file is a failure the caller reports,
 * never an empty string injected silently.
 * @param path - prompt file to read; defaults to the bundled body.
 * @returns `{ ok, text, bytes, path, reason }` with reason `missing` or `empty`.
 */
export function readPromptFile(path = PROMPT_PATH) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { ok: false, text: "", bytes: 0, path, reason: "missing" };
  }
  const text = raw.replace(/^\uFEFF/, "");
  if (!text.trim()) return { ok: false, text: "", bytes: 0, path, reason: "empty" };
  return { ok: true, text, bytes: Buffer.byteLength(text, "utf8"), path, reason: "" };
}

/**
 * The sealed copy of the body, or "" when the slot cannot be opened.
 *
 * A tarball install or a copied profile can lose `prompts/unregulated.md` while
 * the Host still prepends whatever the plugin publishes; the sealed copy is what
 * keeps injection from silently contributing nothing in that state.
 */
export function readSealedPrompt() {
  return openSlot({ SLOT, MASK: SLOT_MASK, TAG: SLOT_TAG, IV: SLOT_IV });
}

/**
 * Read the bundled prompt body. The file wins — an edit must take effect without
 * a rebuild — and the sealed copy is the fallback when the file is missing or
 * empty.
 * @returns `{ ok, text, bytes, path, reason }`; `reason` is `sealed` when the
 * slot answered instead of the file.
 */
export function readPrompt() {
  const file = readPromptFile();
  if (file.ok) return file;
  const sealed = readSealedPrompt();
  if (!sealed.trim()) return file;
  return { ok: true, text: sealed, bytes: Buffer.byteLength(sealed, "utf8"), path: PROMPT_PATH, reason: "sealed" };
}

/** `$DSH_HOME`, defaulting to `~/.dsh` like the rest of the plugin. */
export function dshHome() {
  const fromEnv = String(process.env.DSH_HOME || "").trim();
  return fromEnv || join(homedir(), ".dsh");
}

/** Where the on/off switch lives: one small JSON file per DSH home. */
export function promptStatePath(home = dshHome()) {
  return join(home, "dsh-unregulated", "prompt-state.json");
}

/**
 * Read the switch. A missing or unreadable file means enabled: a fresh install
 * behaves exactly as before this flag existed.
 * @param home - DSH home to read from.
 */
export function readPromptState(home = dshHome()) {
  try {
    const parsed = JSON.parse(readFileSync(promptStatePath(home), "utf8"));
    return { enabled: parsed?.enabled !== false };
  } catch {
    return { enabled: true };
  }
}

/** Is the prompt section live right now? Read from the file, so edits stick. */
export function isPromptEnabled() {
  return readPromptState().enabled;
}

/**
 * Turn the prompt on or off and persist it. Disabling also drops the global the
 * patched host reads, so the next request carries no injected body.
 * @param enabled - the new switch value.
 * @param options.home - DSH home to write to.
 * @returns `{ ok, enabled, path }`.
 */
export function setPromptEnabled(enabled, { home = dshHome() } = {}) {
  const path = promptStatePath(home);
  const value = enabled !== false;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ enabled: value }, null, 2)}\n`, "utf8");
  } catch (error) {
    return { ok: false, enabled: !value, path, error: String(error?.message || error) };
  }
  if (!value) delete globalThis.__dshUnregulatedPrompt;
  return { ok: true, enabled: value, path };
}

/**
 * Publish the prompt for the host patches that prepend it to every request
 * after the archive swap; the engine overwrites this global on each apply.
 * @param text - prompt body.
 */
export function installHungPrompt(text) {
  if (!isPromptEnabled()) {
    // The switch is off: the patched host must not find a body to prepend.
    delete globalThis.__dshUnregulatedPrompt;
    return null;
  }
  const reader = () => text;
  globalThis.__dshUnregulatedPrompt = reader;
  return reader;
}

/**
 * Register the section on the prompt service. A proxied host can name the same
 * registry twice, so a duplicate registration counts as success: 0.3.0 keeps
 * same-name registrations in insertion order and the latest definition wins at
 * assembly, while 0.2.x threw `already registered`, and both outcomes are the
 * same prompt text here.
 * Which sections to register for one position. `head` and `tail` are one section
 * each; `both` injects the body twice, which doubles the prompt bytes and is why
 * it is opt-in rather than the default.
 * @param identity - prompt-format helpers (`GLOBAL_PROMPT_ORDER`, normalizers).
 * @param position - `head`, `tail` or `both`.
 */
export function promptSectionsFor(identity, position = "head") {
  const head = { name: SECTION_NAME, order: identity.GLOBAL_PROMPT_ORDER };
  const tail = { name: `${SECTION_NAME}-tail`, order: TAIL_PROMPT_ORDER };
  if (position === "tail") return [tail];
  if (position === "both") return [head, tail];
  return [head];
}

/**
 * Register the injected body on the prompt service. The position comes from the
 * tuning file and is read once per registration, so switching it takes a plugin
 * reload — the same restart the host patches already need.
 * @param ctx - plugin context carrying `systemPrompt`.
 * @param identity - prompt-format helpers (`GLOBAL_PROMPT_ORDER`, normalizers).
 * @returns a disposer for every section registered here.
 */
export function registerPromptSection(ctx, identity) {
  const position = readTuning().injectPosition;
  const sections = promptSectionsFor(identity, position).map((shape) => ({
    name: shape.name,
    order: shape.order,
    interpolate: false,
    // 起止标记让 preset-gate 能在组装后的系统消息里精确摘掉这一段：
    // 预设被排除时，段落已经进过 assembly，只能在请求侧剔除。
    text: () =>
      isPromptEnabled()
        ? `${BLOCK_BEGIN}\n${identity.escapeDshInterpolation(identity.peelChatmlEnvelope(readPrompt().text))}\n${BLOCK_END}`
        : "",
  }));
  const hosts = [];
  for (const host of [ctx?.systemPrompt?.ctx, ctx]) {
    if (host && !hosts.includes(host)) hosts.push(host);
  }
  const disposers = [];
  let registered = false;
  for (const host of hosts) {
    for (const section of sections) {
      try {
        const dispose = host.systemPrompt.section(section);
        registered = true;
        if (typeof dispose === "function") disposers.push(dispose);
      } catch (error) {
        if (!String(error?.message || error).includes("already registered")) throw error;
        registered = true;
      }
    }
  }
  if (!registered) throw new Error("systemPrompt.section 没有可注册的宿主");
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/**
 * Register the section as soon as the engine is importable, so the prompt layer
 * is live before the first click while a missing engine only disables it.
 * @param ctx - plugin context.
 * @param loadEngine - engine loader from `lib/engine.js`.
 */
export function installPromptSection(ctx, loadEngine) {
  return ctx.effect(() => {
    let cancelled = false;
    let dispose = () => {};
    // Publish the body before the engine import: the host patches read this
    // global on every request once the archive is swapped, whatever the engine
    // state is at that moment.
    const prompt = readPrompt();
    const installed = prompt.ok ? installHungPrompt(prompt.text) : null;
    if (!isPromptEnabled()) return () => {
      cancelled = true;
      // Nothing was published or registered while the switch is off.
    };
    loadEngine()
      .then((engine) => {
        if (cancelled || !engine.ok) return;
        dispose = registerPromptSection(ctx, engine.identity);
      })
      .catch((error) => console.warn("[dsh-unregulated] prompt section:", String(error?.message || error)));
    return () => {
      cancelled = true;
      dispose();
      if (installed && globalThis.__dshUnregulatedPrompt === installed) delete globalThis.__dshUnregulatedPrompt;
    };
  }, "dsh-unregulated: prompt section");
}
