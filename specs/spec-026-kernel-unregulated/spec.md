# Spec 026 · 将 dsh-unregulated 完整内置到 Spark 内核

## 背景
用户在 Spec 025 完成后要求把我们的 dsh-unregulated 内置到 spark-harness 的内核里。
Spec 025 只同步了 1.4.1 的只读诊断子集，并明确没有加载提示词、改写授权或模型拒绝重试。
本任务按 Spec 006 已确认的内置语义推进：默认的 DSH 内核已经带有完整行为，不需要启用插件、点击按钮或打开 Unregulated 页面。

## 目标
把 dsh-unregulated 1.4.1（提交 98b2414e1dcd252ff2e2d3f66487feaa6b204708）当前随包的核心能力编入 Spark 自带的 DSH 0.3.0-rc.2 内核：
完整补丁表、随包提示词和拒绝重试阶梯（含洗稿、续写和拆分档，以及配套的调参、预设排除和审计）。
交付物必须能从干净的锁定依赖和仓库内源码重建，不依赖邻接的 dsh-unregulated 仓库。

## 非目标
- 不移植插件界面的悬浮胶囊、设置页、HTTP 路由、Agent 工具、一键激活/恢复、桌面解包换包、命令包装或自更新。
- 不修改本机已安装的 DSH、dsh-unregulated 源仓库、真实用户配置、账号或外部服务。
- 不向用户重新提供启用/停用开关；旧版 Spark 的 Unregulated 启停状态不决定默认行为。
- 不提交、推送、发布安装包或部署服务。

## 当前行为
内核只锁 0.3.0-rc.2，附带 1.4.1 的只读诊断模块和测试；构建时打 0 个补丁，`patch-report.json` 为空，不注册提示词或重试。
`vendor/dsh-unregulated` 只有 diagnostics、许可、来源清单和 derived package.json。

## 目标行为
- Spark 内核构建时以隔离进程对内核产物应用 dsh-unregulated 的完整补丁表（82 条定义），并执行 0.3.0-rc.2 的子代理权限锁修补；只跳过源码表明确允许的可选/缺失项，失败即不发布。
- 内核自带 `spark-harness-unregulated` 运行时，由 DSH base 配置默认加载；个人 Web 和 SDK 使用同一个内核，无需用户配置或插件副本。
- 随包提示词默认生效，覆盖 standard/chat/ptc/minimal/cordis 和 SDK 路径；完整预设仍保留该段且只注入一次；旧的 `unregulated/state.json` 或 `prompt-state.json` 关闭状态不关闭它。
- `llm/stream` 上的拒绝重试阶梯按 dsh-unregulated 默认参数生效，支持调参文件、注入位置和预设排除。DSH 0.3.0 的消息内容块格式下，洗稿请求使用真实的用户文本，并能在重试后交付。
- 不暴露 Unregulated 页面、工具或 HTTP 接口；不改变 Spark 的好友授权、会话归属、程序文件保护和模型路由职责。
- 内核清单、运行校验、构建缓存和发行完整性覆盖补丁目标、内置运行时代码、提示词、base 配置及新增的 base 依赖绑定；旧的诊断-only 缓存和棋盘外文件不能被当作新内核。

## 功能需求
1. 扩展 `vendor/dsh-unregulated` 到 1.4.1 所需源码、提示词、许可和来源清单；逐文件校验哈希，派生文件说明原文件哈希与改动。运行时所需模块随内核产物分发。
2. 构建阶段在临时目录内复制干净运行时后，以 `HOME`/`DSH_HOME` 隔离和 Node 权限模式运行独立补丁进程；断言所有目标位于临时目录内，调用上游 `applyPatches` 和 `repairHost`，清理临时 `.dshunregulated.bak`，写出真实报告。
3. 生成并安装 `spark-harness-unregulated` 运行时包到内核 `node_modules`；在 `@deepseek-ai/dsh-base` 的补丁行中默认插入该 Host 插件，并在其 package.json 中声明依赖，使 DSH 的 bundle 解析能绑定到内核内的包。不得用用户 profile 内副本来替代。
4. 运行时模块复用 vendor 的 prompt/preset-gate/tuning/audit/refusal-retry 模块。提示词在插件中注册；拒绝重试直接注入并使用 `llm` 服务，通过带标记的 `llm.stream()` 重试，避免嵌套阶梯。
5. 修复集成时发现的 0.3.0 兼容问题：请求消息的字符串 content 在重试前转为文本内容块；洗稿请求从结构化 content 提取用户文本而不是 `String(array)`；补丁 #40 的 complete 分支保留 `spark-harness:program-files` section，避免完整预设丢失程序文件保护或依赖重复兜底。这些修改以派生来源记录，不改变外层协议。
6. 内核元数据升级为完整内置范围、上游版本、来源哈希、提示词哈希和补丁定义数。构建和运行共用同一契约，清单包含新增文件；缓存只在补丁报告完整且有效时复用。
7. 文档与交接说明准确描述默认生效的提示词、补丁和重试，以及不支持的可选界面/自更新能力；不把未应用的补丁说成已生效。

## 边界条件
- 仅使用临时目录、回环模拟模型和合成工作区；不读取或写入真实用户 DSH 的 profile、凭据或会话。
- `dsh-base` 的绑定只在内核产物内修改；原 `node_modules` 和桌面安装保持原字节。
- 0.3.0-rc.2 的宿主文件布局变化会使严格补丁失败；可选/第三方缺失按上游 `summarizeApplyReport` 语义记录，不虚报数量。
- Windows/Linux 交叉构建只验证产物与静态契约，不冒充真机运行。

## 技术约束
沿用 Node.js 24.24.0、npm 锁、TypeScript ESM、现有 `scripts/build-kernel.mjs` / `kernel-runtime.mjs` / `kernel-cache.mjs` / `kernel-preflight.mjs` 流程；不改 DSH 锁版本和 Electron 版本。
内核运行时使用 Node 内置模块和内核内文件，不新增 npm 依赖；`vendor` 是唯一源码来源。

## 兼容性要求
- 保持个人 Web、SDK、团队中转、好友授权、任务工具、程序文件保护、模型 API 和桌面整包更新的现有接口与数据。
- 依赖锁仍只接受 0.3.0-rc.2，构建失败不得发布半成品内核；发行产物仍保持 `kernel.json + node_modules` 顶层布局。
- 安装版/开发版继续通过同一套内核路径加载；不回退到个人 DSH 安装。

## 验收标准
- [x] vendor 来源可追溯，所需文件全部通过哈希校验；派生改动有记录；不依赖邻接仓库。
- [x] 干净依赖构建成功：补丁表全部处理，严格项无失败，真实报告与构建结果一致，临时目录外无写入。
- [x] 内核内的默认插件在 Web 和 SDK profile 实际加载；提示词在 standard/chat/minimal 及 SDK 请求中各出现一次，旧 off 状态不妨碍。
- [x] 拒绝重试实际工作：首轮拒绝后能进入洗稿和后续请求，重试使用标记且不递归，洗稿拿到真实用户文本，最终交付到达客户端。
- [x] 无 Unregulated 页面、工具、路由或启停；本机 DSH 和原依赖未被改动。
- [x] 清单、缓存与发行完整性覆盖新增/修改文件；旧内核清单和旧缓存不可复用。
- [x] 相关测试、类型检查、Lint 和风险相称验证通过，独立验收 PASS。

## 待确认问题
无。沿用 Spec 006 已确认的“默认内核行为、不要 Unregulated 页面/工具/开关”的范围；不恢复插件式管理或自更新。
