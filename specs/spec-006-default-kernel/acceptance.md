# Acceptance
## Result
PASS

本结论为 Spec006 默认内核与完整性返工的独立复核。好友执行架构以用户最新要求和 [Spec007 验收](../spec-007-unified-harness/acceptance.md) 为准；旧“好友走原隔离 SDK”标准已由 Decision007 废止。

## Spec Coverage
- 原样 1.2.0 vendor、构建时默认修改内核、无启用/关闭管理页的既有有效证据继续保留。
- 个人 Web、openSparkHarness、SparkHarness 使用共同内核；好友来信现在交给接收方正在运行的同一 Harness，而非原版 peer SDK。
- 原 FAIL 的两项返工均通过本轮独立复核：必需入口/包元数据/实际解析路径共享完整性约束；双语 README 已删除失效的恢复补丁、关闭提示、更新和自动回收说明。

## Validation
- Risk Level: S3。
- 只读审阅 `src/kernel-contract.ts`、`src/kernel.ts`、build/preflight、SDK 入口、完整性测试和双语 README。构建缓存与运行前检查均使用 `verifiedKernelRequire`/`kernelIntact`，73 个清单文件包含 CLI、provider、预设入口及元数据；所有解析需位于内核 `node_modules`，不允许父目录回退或外部 symlink。
- 复用 `round006-rework-fresh-fallback.log`：2/2 检查通过，缺 CLI 的新进程反例证明原生 resolver 可向上搜索，而当前缓存/启动均拒绝；缺 provider、元数据变化、外部 symlink 同样拒绝。
- 复用 `round006-rework-build.log` 的实际重建、语法与原生 SDK 握手通过；`round007-build-r3` 验证新架构复用的是完整 1.2.0 产物。
- 既有 vendor 149 测试 + 16 自检及默认内核浏览器结果不机械重跑。旧报告中的 peer 隔离用例不再作为现行验收依据。
- 新架构的真实双端请求、默认模型/预设/偏好与同输入三态事务、源/原依赖/安装版保护哈希见 Spec007 Acceptance，均已阅其记录。

## Issues
无未解决的两项内核返工问题。

## Regression Risks
保留调用方明确提供 `dshBin` 和原名 `DeepSeekHarness`/`HarnessClient` 的兼容契约；不将它们误称为无条件使用 Spark 默认内核。未验证 Windows 或真实收费模型。

## Required Rework
无。首次 FAIL 全文原样保存在 `/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round006-acceptance-first.md`，没有删除失败证据。本轮验收未修改业务代码或测试。
