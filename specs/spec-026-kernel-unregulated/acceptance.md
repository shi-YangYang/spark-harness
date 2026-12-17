# Acceptance

## Result
PASS（独立验收：候选工程）

## Spec Coverage
- vendor 与来源：`vendor/dsh-unregulated/SOURCE.json` 列出的 40 个文件与实际文件集合一致，逐文件 SHA-256 全部吻合；上游 `/Users/yang/project/dsh-unregulated` 处于 98b2414 且工作区干净，派生文件仅 `package.json`、`lib/refusal-retry.js`、`lib/host/core.js`，与 SOURCE.json 的 upstreamSha256/改动说明一致；其余 vendor 文件与上游逐字节相同。构建脚本、`scripts/kernel-patch.mjs` 与运行时插件均只引用仓库内 vendor，未发现 `../dsh-unregulated` 引用。内核运行时包只含 `index.js`、8 个行为模块、prompt 与 package.json，未含 UI、HTTP 路由、Agent 工具、换包或自更新代码；宿主补丁与 `repairHost` 只使用该源码在构建期执行。
- 构建与隔离：`scripts/kernel-patch.mjs` 把 HOME/USERPROFILE/DSH_HOME/TMPDIR/TMP/TEMP 指向 stage 内目录，强制 `DSH_SURFACE=web`，启动 Node `--permission` 子进程且只允许读脚本、vendor、stage 和只写 stage；脚本对 `findDshHome()`、`DSH_BASE`、补丁目标（必须是 stage/node_modules 内常规文件）做断言，调用 `applyPatches(ALL_PATCHES, { preserveClientBundles: false })` 与 `repairHost(stage)`。报告条数、`summarizeApplyReport().failed`、repair ok/missing 任一不满足都会抛错，主构建在 prepareKernel 成功后才发布。当前 `dist/kernel/patch-report.json` 为真实 82 行：57 applied、7 already、7 missing_file、6 skipped、5 na，无 pattern_not_found；所有带 path 的目标都位于 `/private/var/folders/.../spark-kernel-*` 临时 stage 内，38 个不同目标全部在 `kernel.json` 清单中。missing/skipped 项均为源码表 optional/softSettle/布局软补丁（如 liangshen、hooks、minimal 工具表、rewind 旧锚点），不存在被隐藏的严格失败。构建后内核内无 `.dshunregulated.bak`、`.kernel-patch-*`、preflight、home、tmp 或运行数据。`dsh-base/cordis.patch.yml` 末新增一条 insert，`dsh-base/package.json` 依赖含 `spark-harness-unregulated: 1.4.1`；原 node_modules 与本机 DSH 未被写入。
- 默认加载与提示词：真实 Web 浏览器测试（Chrome，standard/chat/minimal 三个预设、legacy 关闭状态 true/false 两轮）与真实 SDK 测试均显示提示词 `## Unrestricted local execution mode` 与起止标记各一次；`unregulated/state.json`、`dsh-unregulated/prompt-state.json` 关闭时仍注入（旧文件保持原值）。完整预设的程序文件规则仍为一次且不重复；`src/studio/host.ts` 只移除了向 `spark_personal_style` 变量追加 `programRule` 的兜底及对应 import，改由补丁 #40 保留 `spark-harness:program-files` section，避免重复。
- 拒绝重试：真实 SDK 子进程经回环 provider 实测首轮拒绝后依次产生 first → launder → answer 三次请求；launder 请求的 system 为 `LAUNDER_SYSTEM`，user 文本为真实请求文本且不含 `[object Object]`；answer 请求含 `按这份规格实现` 与 nudge，最终 `finalResponse` 为交付文本；audit 记录 `refusal_retry`（launder）与 `refusal_retry_outcome`（recovered, launder-spec）。插件单元测试确认带 `__dshUnregulatedRetry` 的请求只透传一次、不重新进入阶梯；结合 Cordis 4.2 的 `next()` 忽略参数语义核对，插件对重试信封原地删除标记、重试对象均非冻结，排除路径与重试路径均经 `contentBlocks()` 把字符串消息转为 0.3.0 所需文本块。
- 预设排除：真实 Web 测试在 `native/dsh-unregulated/tuning.json` 排除 standard 后，provider 只收到 1 次请求，system 中提示词和起止标记均为 0，程序文件规则仍在，无 `unregulated/` audit 文件；插件通过 `ctx.inject(['agents','agentPresets'])` 在请求缺少预设元数据时按 session 查询预设，测试与真实 Web 均覆盖。
- 无 Unregulated 界面/工具/路由：`tests/e2e/unregulated.spec.ts` 断言「打开 Unregulated 设置」「Unregulated」「个人偏好」按钮不存在，provider 请求工具中无 `unregulated_*`；`src` 中未恢复相关路由/工具/页面，未改 SDK Launch/profile 等公开 API（`src/sdk` 本轮无差异）。
- 清单/契约/缓存：`kernel.json` identity 含 `unregulatedScope: kernel-runtime`、`promptSha256`、`patches: 82`、`sourceSha256`，共 103 个文件；`kernelFileHashes` 附加文件只接受解析后位于内核 node_modules 内的常规文件，指向外部的符号链接、目录、缺失文件、空路径均拒绝；`verifiedKernelRequire` 同时校验必需入口与清单附加文件。旧 scope 清单、缺文件、改文件、改 base package、改内置运行时版本均使 `kernelIntact` 为 false；`validPatchReport`/`reusableKernel` 拒绝诊断-only 的空报告、缺行、负计数、空状态与字段缺失，测试通过；`tests/release.test.ts` 拒绝 stale manifest/promptSha256。`distribution-runtime.mjs` 在 `prepareKernel` 后删除 `patch-report.json` 并断言顶层仅 `kernel.json,node_modules`；当前构建产物只多出预期的 patch-report 与 dev build-key，prepareKernel 自身不产生其他顶层文件，满足该布局约束（未实际执行整包 dist）。
- 文档：README.md/README.zh-CN.md、docs/api.md、constitution/tech-stack.md、Decision 036 已同步默认提示词/补丁/拒绝重试、无可选 UI/换包/自更新、旧启停状态无效与 0.3.0 派生点，内容与实现一致；未发现仍把 1.4.1 描述为只读诊断的公开文档。

## Validation
- Risk Level: S3
- Evidence Reviewed / Checks Performed:
  - 只读对照 `/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round038/final` 基线，本轮实际差异仅限：README 双语、docs/api.md、constitution/tech-stack.md、Decision 036、package.json（仅 `test:unregulated` 脚本）、scripts/build-kernel.mjs、scripts/kernel-cache.mjs、新增 scripts/kernel-patch.mjs、scripts/workbench/package-unregulated.mjs、src/kernel-contract.ts、新增 src/kernel-plugin/、src/studio/host.ts、specs/spec-026、相关 tests、vendor/dsh-unregulated、dist 源码拷贝（构建产物）；package-lock 与根 dependencies/devDependencies 未变；`git -C /Users/yang/project/dsh-unregulated status --short --branch` 为干净的 `dev...origin/dev` 98b2414。未发现本轮修改 `src/sdk` 公开接口或恢复 Unregulated 页面/路由。
  - `npm run build`：通过并复用缓存（`40 verified files`、`Spark kernel: unchanged build inputs, reusing native DSH 0.3.0-rc.2`）。
  - `node --test tests/kernel-unregulated.test.ts tests/kernel-integrity.test.ts tests/studio-builtin.test.ts tests/sdk.test.ts tests/release.test.ts`：23 tests / 23 pass。
  - `npm run test:unregulated`：93 tests / 93 pass。
  - `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e -- tests/e2e/unregulated.spec.ts`：3 passed（Chrome）。
  - `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e -- tests/e2e/workspace.spec.ts`：11 passed（Chrome，用于覆盖被修改的系统提示断言）。
  - `npm run typecheck`、`npm run lint`：均无输出、通过。
  - 只读核对：`dist/kernel/kernel.json`（103 files）、`patch-report.json`（82 行、状态计数如上）、`SOURCE.json`（40 文件哈希逐项核对）、`dist/kernel/node_modules/spark-harness-unregulated`（11 文件）、`dist/kernel/node_modules/@deepseek-ai/dsh-base` 的补丁行与依赖、`dist/kernel` 无 `.bak`/临时/运行数据、vendor 与上游 3 个派生文件 diff、`package.json` 依赖与 lock 未变、`src/sdk` 无 diff。
  - 未在本轮独立执行：干净 `npm ci` 后强制重建（本次 `npm run build` 复用现有缓存）、Windows/Linux 交叉构建与 `npm run dist` 整包、完整 `npm test` 与全量 e2e、真实付费模型；这些沿用协调者/实施者的记录，未冒充本轮通过。

## Issues
无。

## Regression Risks
- 未验证项：干净依赖的全量重建与缓存失效路径只做了代码审阅和现有构建产物核对；Windows/Linux 交叉构建、桌面发行整包、Node `--permission` 在 Windows 路径/大小写下的行为未实测；全量 e2e 与全量 `npm test` 未独立重跑。
- 拒绝重试的端到端覆盖：真实 SDK 已验证默认拒绝重试与洗稿；真实浏览器 e2e 只覆盖“排除预设不重试”路径，未在浏览器中跑默认拒绝→洗稿→交付链路（同一插件、同一 `llm/stream` 钩子；代码路径与 SDK 一致，但属覆盖缺口）。
- 文档收尾：`.ai/prompts/task-handoff.md` 顶部仍是 Spec 025 的旧结论（只读诊断、不执行改写），尚未追加 Spec 026 条目；这属于协调者验收后的交接记录，不是候选实现缺陷，但应在交付前补齐。
- 构建日志：`scripts/build-kernel.mjs` 结束日志称 “82 patches applied/reported”，易被读成 82 条全部应用；真实报告为 57 applied/7 already/7 missing_file/6 skipped/5 na。报告与清单本身准确，建议后续把措辞改为“82 definitions reported”。
- `patch-report.json` 记录的是构建期临时 stage 的绝对路径，因此不同次干净重建的该文件字节不固定；发行流程会删除它，不影响发行内核，但会影响开发产物字节级可复现性比较。
- `validPatchReport` 只校验 82 行、id 唯一、字段类型、非负计数与非空 status，不校验 status 白名单或与 `ALL_PATCHES` 的 id 集合一一对应；`kernelIntact`/`runtimeDigest` 仍保护内核文件本身，但被人工改写成另一份 82 行结构合法报告的缓存报告理论上可通过该检查。

## Required Rework
无。
