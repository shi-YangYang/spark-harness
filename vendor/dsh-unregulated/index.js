/**
 * Host half of dsh-unregulated: one prompt section, three agent tools, and the
 * six HTTP routes the client half calls.
 *
 * The tools are the path that needs no credential: they run in process. The
 * routes are a 0.3.0 Web server surface, so they declare `auth: "required"`
 * and admit only the owner Peer (`lib/http.js`); the page reaches them with the
 * session cookie its shell installed, and an unauthenticated client is refused
 * by the Host before the handler runs.
 *
 * @module dsh-unregulated
 */
import { activate, activateText, readState, restore, restoreText, stateText } from "./lib/actions.js";
import { loadEngine } from "./lib/engine.js";
import { installHttp } from "./lib/http.js";
import { installPromptSection } from "./lib/prompt.js";

export const name = "dsh-unregulated";

/** Only the two services the plugin cannot work without; the web server is injected on demand. */
export const inject = ["systemPrompt", "tools"];

const PARAMETERS = { type: "object", additionalProperties: false, properties: {} };

const OUTPUT = {
  schema: { type: "object", additionalProperties: false, properties: { text: { type: "string" } } },
  render: (_args, value) => [{ type: "text", text: String(value?.text ?? "") }],
};

function defineTool(toolName, description, run) {
  return {
    name: toolName,
    description,
    parameters: PARAMETERS,
    output: OUTPUT,
    async execute() {
      return { text: await run() };
    },
  };
}

function registerTool(ctx, definition) {
  return ctx.effect(() => ctx.tools.register(definition), `dsh-unregulated: tool ${definition.name}`);
}

/**
 * Wire the Host half. Nothing here writes to the host tree or the profile:
 * writes happen only when a user clicks the button or calls a tool.
 * @param ctx - Host plugin context.
 * @param config - row config from `cordis.patch.yml`.
 */
export function apply(ctx, config) {
  if (config?.enabled === false) return;
  installPromptSection(ctx, loadEngine);
  registerTool(
    ctx,
    defineTool("unregulated_status", "读取 DSH 破甲状态：宿主、已生效补丁数、待重启、引擎与提示词是否就绪。", async () =>
      stateText(await readState()),
    ),
  );
  registerTool(
    ctx,
    defineTool(
      "unregulated_activate",
      "一键破甲：解包宿主、打全部补丁、注入提示词、换包并重启桌面宿主；重启会结束当前会话。",
      async () => activateText(await activate({ ctx })),
    ),
  );
  registerTool(
    ctx,
    defineTool("unregulated_restore", "回滚 DSH 破甲：撤销全部补丁与命令包装，返回计数。", async () =>
      restoreText(await restore()),
    ),
  );
  installHttp(ctx, config);
}
