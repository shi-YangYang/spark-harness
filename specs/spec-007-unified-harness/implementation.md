# Implementation Report

## Summary
已按用户纠正删除“本人 SDK / 无工具好友 SDK”分叉。获授权的好友请求现在进入收件方正在运行的原生 Harness：`sessionController.create({}) → ctx.agents.get() → followup() → whenIdle()`，使用当前默认模型、预设、工具、工作目录和实时个人偏好。不是再次启动一个好友机器人。

每条请求建立普通原生会话，不自动拼接收件方其他私人历史。完成后的纯文本答复经既有 Social 的 `replyTo` 回到原会话；好友关系、逐条/自动授权、去重和回复不触发自动提问的规则不变。取消信号调用原生 `agent.cancel()`。

## Files Changed
- `src/studio/responder.ts`：复用运行中原生会话/Agent 服务，移除 `openRuntime(peer)`。
- `src/sdk/runtime.ts`、`gateway.ts`：删除 `peer`、`sdk-minimal`、清人格/工作区、工具过滤和来源决定能力的分支；普通 SDK 仍使用已完成的共同构建内核。
- `src/studio/{host,profile,routes,settings}.ts`、`index.ts`：不再构造好友配置副本；实际执行、状态模型均读取原生服务。原生设置变更通知好友界面。
- `src/plugins/usage.ts`、`src/studio/session-usage.ts`：来源只影响计量。持久化原生来信会话 ID，子会话继承；宿主观察原生事件，个人扫描排除来信来源，避免双计；兼容旧 SDK peer 数值记录。
- `web/src/{FriendChat,PendingQuestions,PersonalPreferences}.tsx`：移除旧“不能使用工作区/工具”“不影响好友代答”文案，准确说明同一 Harness 和可信好友授权。
- SDK、profile、usage、双端浏览器测试及 `tests/local-model.ts`：使用新执行契约；本机模型 smoke 改为真实工作台 HTTP 链路。
- 双语 README、`docs/{api,credits}.md`、constitution：同步单内核/实时接收方配置，不再描述两套 SDK。

## Important Decisions
- 原生 API 事实：锁定依赖的 `dsh-api-session-controller/src/agent.ts` 调用 `agentPresets.resolve(undefined)` 取得当前默认预设；Agent options 以 getter 调用 `agentDefaultModel.currentSelection()`，不是复制启动时模型。原生 `systemPrompt` 变量每次读取已保存个人偏好。
- 来信与本人可以各有会话，但不能按来源替换 SDK、人格或删工具。各人 home、模型凭据、私人历史仍各自持有；中转不接收这些配置。
- `peer_usage_sessions` 仅保存不透明 session ID，不选择模型/预设/能力；宿主级计量在原生会话后续使用及重启后保留来源。
- 原启动 `spark-model` provider 是命令行 overlay，原生 UI 明确拒绝编辑它。实时模型验证走原生支持的新增 provider、选为默认模型流程；未扩大修改启动 provider 设计。
- 保留 Spec006 已完成的内核/vendor/73 文件完整性成果，没有重做补丁，也没有恢复管理页面或更新器。

## Validation
- Risk Level: S3（共享执行、权限能力与原生会话计量）。仅验证直接影响范围；全部模型请求来自回环受控服务、临时 home，未使用真实账号/收费模型。
- 证据统一在 `/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/`，每组保留 `.stdout`、`.stderr`、`.exit`。
- `round007-typecheck-r4`：通过。`round007-lint`：20 个直接改动源码/测试文件通过。
- `round007-build-r3`：通过；复用未改变的 1.2.0 内核产物，只重建受影响宿主/扩展。
- `round007-tests`：SDK、Social、HTTP、profile、session usage 共 15 项通过。
- `round007-tests-r2`：后续计量/状态改动影响的 ledger、session usage、profile、HTTP 共 11 项通过；未重复无关已通过检查。
- `round007-message-probe.mjs <repo root>`：可独立复用的旧/新/回滚同输入 HTTP 探针，不断言旧/新必同；仅输出布尔值/计数/hash，不输出凭据或 prompt 全文。本次 stdout：普通私信 0 次调用、授权前 0、授权后 1；原会话答复为 true，收件方最新 persona 为 true，旧启动 persona/发送方 persona 均 false，共同内核 true，工具 33 个。
- Chrome `round007-browser-r3` 第一项（9.0s）：双工作台不同个性化、A 向 B 发问并原会话收回复；B 保存新偏好后下一条立即采用新值；A 本人助手答复转发给 B；反向 B 向 A Harness 发问采用 A 偏好；各次共同内核、正常工具集，普通私信及助手回复不自动循环；关系移除、手动/自动授权及 peer 用量通过。后续未重跑该已通过项。
- Chrome `round007-browser-r5`（7.6s）：原生 UI 改收件方默认预设为 Chat，新增当前 provider 并选择 `spark-current`；本人及随后好友请求实际都使用该模型，工具集完全相同（含 `web_fetch`），完整 system prompt 相同且含接收方 persona/共同内核；不带入本人已有私聊。计量观察 personal=1、peer=1，没有双计。
- `round007-native-cancel-r2`：真实模型主请求在团队退出后连接被取消，`cancelledPrimaryConnection=true`、`replyCount=0`、`status=signed-out`；2 个模型请求包含辅助标题请求，均受控本地。
- Chrome 截图：`round007-browser/{home,preferences-mobile,friends,mobile,usage-mobile,native-live-defaults}.png`。
- 失败保留：初次 typecheck 暴露旧测试/本机 smoke 的旧 responder 签名，已适配；browser r1/r2 是已打开对话及同文旧回复定位/等待错误；r3 新用例遇到 overlay 不可编辑的既有约束；r4 未打开模型子菜单。对应 stdout/stderr/exit 和 failure-context 均保留，按实际 UI 修正后通过；未修改产品去迎合错误测试。

## Known Limitations
本报告是实施验证，不是独立最终验收。未运行真实外部模型、本机收费模型、生产账号或跨公网部署；未运行 opt-in `tests/local-model.ts`。已有原生默认 provider overlay 的不可编辑限制未改，原生新增 provider/默认选择已实际验证。共同内核默认能力已包含本机工具，须只授权可信好友；本轮没有重新设立好友专属工具限制。

## Remaining Questions
无阻塞实施问题。等待新的独立验收。仍在 `dev`；保留前轮所有未提交修改，未 commit、push、变更已安装 DSH、源项目或原依赖。四角色事务归档、原对象保护 hash、旧状态和回滚由协调 Agent 统一维护。
