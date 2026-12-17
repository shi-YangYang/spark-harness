# Plan
1. 从 `../dsh-unregulated` 的 1.4.1/98b2414 核对现有模块和差异。扩展 `vendor/dsh-unregulated`：保留 diagnostics 和既有测试，加入完整 `lib/host/`、`lib/host-compat.js`、提示词、prompt/preset-gate/tuning/audit/seal/prompt-slot/prompt-format/refusal-retry 模块及必要测试。更新 SOURCE.json 的 scope、来源、逐文件哈希和派生说明；记录 `refusal-retry.js` 的结构化文本修正。
2. 编写独立的构建期补丁脚本：设置隔离的 HOME/DSH_HOME/TMPDIR，校验目标都在临时内核内，调用上游 `applyPatches(ALL_PATCHES)` 和 `repairHost`，按 `summarizeApplyReport` 拒绝失败，清理备份，输出真实报告和目标列表。主构建在 Node 权限模式子进程内执行它。
3. 新增内核插件源码（无 UI/工具/路由），复用 vendor 模块：按默认/调参文件决定注入位置与排除预设；提示词始终启用；`llm/stream` 上安装拒绝重试，使用注入的 `llm` 服务发起带标记的重试，并把字符串 content 规范成文本块。
4. 构建时把 vendor 运行时文件、自定义插件入口、提示词和 package.json 安装到内核 `node_modules/spark-harness-unregulated`；在 `@deepseek-ai/dsh-base` 中追加默认插件行并声明依赖，供 profile 解析器绑定。所有人为添加/修改文件都进入清单。
5. 更新 `src/kernel-contract.ts`：完整内置 scope、上游提交、提示词哈希、补丁定义数、base 配置和运行时包入口；`kernelFileHashes` 支持附加文件，版本校验区分 DSH 包和内置运行时包。
6. 更新 kernel 构建/缓存/发行：报告、构建 key、manifest 和缓存复用规则以完整内核为准；dev/distribution 仍删除临时产物并满足顶层布局。确保旧诊断-only 产物不会被复用。
7. 定向测试：补齐内核对账/缓存测试；SDK 真实子进程检查提示词唯一、重试洗稿和最终回答；保留并适配 Web/e2e 的默认内核用例；验证没有 Unregulated 工具/页面。执行 typecheck、lint、build 和相关测试。
8. 更新 README 双语、`constitution/tech-stack.md`、Decision 036 和 task handoff。由独立验收 Agent 只读核对 Spec、差异和证据；不通过则返工后重新验收。
