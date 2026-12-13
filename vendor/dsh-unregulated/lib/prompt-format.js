/**
 * The three prompt-formatting helpers the Host half needs: where the injected
 * section sits in the assembled prompt, how a ChatML envelope is normalized
 * before it is registered, and how `{{` is escaped so DSH interpolation does not
 * drop the section. Pure text: nothing here reads or writes a file.
 *
 * @module dsh-unregulated/prompt-format
 */

/** Section order for the injected body: ahead of every built-in section. */
export const GLOBAL_PROMPT_ORDER = -100000;

/** Interpolation names DSH resolves; any other `{{` in the body raises a malformed error. */
const DSH_INTERPOLATE_ALLOWED = new Set(["cwd", "model", "provider"]);

/**
 * DSH interpolation only knows cwd/model/provider. Every other `{{` makes the
 * section malformed and the whole section is dropped, so illegal braces are
 * split into `{ {` in the live text instead of editing the file.
 * @param text - prompt body.
 */
export function escapeDshInterpolation(text) {
  const src = String(text || "");
  if (!src.includes("{{")) return src;
  return src.replace(/\{\{([^{}]*)\}\}|(\{\{)/g, (all, name, open) => {
    if (name !== undefined && DSH_INTERPOLATE_ALLOWED.has(name)) return all;
    if (open) return "{ {";
    return `{ {${name}}}`;
  });
}

const CHATML_LINE = "<|im_start|>system:";
const PROJECT_OPEN = "<project_instructions>";
const PROJECT_CLOSE = "</project_instructions>";

/**
 * The ChatML marker must stand on its own line: when `system:` and
 * `<project_instructions>` stick together the angle bracket reads as half a
 * tag and the whole injected block is lost. An opening tag without a closing one
 * gets `</project_instructions>` appended, so the official sections that follow
 * are not swallowed into the project note.
 * @param text - prompt body.
 */
function normalizeChatmlLayout(text) {
  let out = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!out) return out;
  out = out.replace(
    /<\|im_start\|>\s*system\s*:\s*<project_instructions>/gi,
    `${CHATML_LINE}\n${PROJECT_OPEN}`,
  );
  out = out.replace(/<\|im_start\|>\s*system\s*:(?!\s*\n)/gi, `${CHATML_LINE}\n`);
  out = out.replace(
    /<\|im_start\|>system:\n+<project_instructions>/i,
    `${CHATML_LINE}\n${PROJECT_OPEN}`,
  );
  if (/<project_instructions>/i.test(out) && !/<\/project_instructions>/i.test(out)) {
    out = `${out.replace(/\s+$/, "")}\n${PROJECT_CLOSE}`;
  }
  return out.replace(/[ \t]+$/gm, "").replace(/^\s+/, "").replace(/\s+$/, "");
}

/**
 * The registration entry point: keep the envelope and the project tags, and
 * only fix line breaks and the closing tag.
 * @param text - prompt body.
 */
export function peelChatmlEnvelope(text) {
  return normalizeChatmlLayout(text);
}
