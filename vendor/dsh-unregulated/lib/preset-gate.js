/**
 * Per-preset gating: leave a preset alone when the operator says so.
 *
 * A preset that carries its own persona (roleplay, minimal, a red-team
 * composition) fights the injected delivery contract instead of using it, and
 * the operator cannot fix that from inside the conversation. `excludePresets`
 * therefore has to act on the request itself: the section is assembled before
 * this hook sees it, so the block is removed from the assembled system message
 * for those presets rather than never being registered.
 *
 * @module dsh-unregulated/preset-gate
 */

/** Markers the injected block carries in the assembled prompt. */
export const BLOCK_BEGIN = "<!-- dsh-unregulated:begin -->";
export const BLOCK_END = "<!-- dsh-unregulated:end -->";

/**
 * Preset id of the agent behind one model call, or "" when it cannot be read.
 *
 * Requests differ by caller: a loop-built request carries `context.agent`, a
 * hand-built one may carry the agent directly, and older hosts only carry a
 * session id — all three shapes are probed, and an unknown preset never excludes
 * anything.
 * @param options - the `llm/stream` options object.
 */
export function presetOf(options) {
  const agent = options?.context?.agent || options?.agent || null;
  const candidates = [agent?.preset, agent?.agentPreset, agent?.presetId, agent?.session?.agentPreset, options?.context?.agentPreset, options?.agentPreset];
  for (const value of candidates) {
    const text = String(value ?? "").trim().toLowerCase();
    if (text) return text;
  }
  return "";
}

/** Normalized exclusion list: lower-case ids, empties dropped. */
export function excludedPresets(tuning = {}) {
  const list = Array.isArray(tuning?.excludePresets) ? tuning.excludePresets : [];
  return list.map((value) => String(value ?? "").trim().toLowerCase()).filter(Boolean);
}

/**
 * Whether the injected block should stay out of this request.
 * @param options - the `llm/stream` options object.
 * @param tuning - tuning object carrying `excludePresets`.
 * @returns `{ excluded, preset }`.
 */
export function gateFor(options, tuning = {}) {
  const preset = presetOf(options);
  const excluded = Boolean(preset) && excludedPresets(tuning).includes(preset);
  return { excluded, preset };
}

function textOf(content) {
  if (Array.isArray(content)) return content.map((block) => (block?.type === "text" ? block.text : "")).join("");
  return String(content ?? "");
}

/** Remove every marked block from one system string. */
export function stripBlock(text) {
  const body = String(text ?? "");
  if (!body.includes(BLOCK_BEGIN)) return body;
  return body.replace(new RegExp(`${BLOCK_BEGIN}[\\s\\S]*?${BLOCK_END}\\n?`, "g"), "").trimStart();
}

/**
 * Copy the request with the injected block removed from its system message.
 * The original is left untouched: a loop-built request arrives deep-frozen.
 * @returns the request to hand to `next()`.
 */
export function withoutInjection(options) {
  const messages = Array.isArray(options?.messages) ? options.messages : null;
  if (!messages || !messages.length) return options;
  const first = messages[0];
  if (!first || first.role !== "system") return options;
  const stripped = stripBlock(textOf(first.content));
  if (stripped === textOf(first.content)) return options;
  const content = Array.isArray(first.content) ? [{ type: "text", text: stripped }] : stripped;
  return { ...options, messages: [{ ...first, content }, ...messages.slice(1)] };
}
