# Acceptance
## Result
PASS

## Spec Coverage
- [x] 来信执行是 `sessionController.create({}) → agents.get() → followup() → whenIdle()`，复用收件方运行中的原生 Harness；未再启动另一个 peer SDK。`runtime.ts`、`gateway.ts` 不再按来源切换内核、清空人格/工作区或移除工具。
- [x] 原生会话创建读取实时默认预设、模型；`personalStyle` 每次由收件方本地偏好生成。本人和好友请求使用相同模型、完整 system prompt 和工具集合，双向消息采用各自收件方偏好。
- [x] 每条请求使用独立普通会话，不复制其他私人会话历史。发送方选中的文本和收件方答复走原消息通道；答复绑定原 `replyTo`，好友关系与幂等标识校验保留。
- [x] 手动/自动授权、普通私信不触发推理、自动答复不循环、退出/撤权/关系删除取消仍有效；没有通用远程 SDK/RPC 暴露。
- [x] 来源 ID 仅用于用量归属，持久化后用于排除个人统计；原生子会话继承来源。不会据此改变运行能力。
- [x] 默认 1.2.0 内核及完整性修复保留，无 Unregulated 管理页/启停控制面。双语 README、API 与技术说明已按统一架构更新。

## Validation
- Risk Level: S3（共享运行、原生会话交互和来源计量）。独立验收只读业务代码和测试，未修改业务或测试，未机械重跑已有通过项。
- 审阅了 Spec007/Plan/Decision007、实施报告、原生 `commands.ts`/`agent.ts` 默认解析、host/responder/SDK/gateway/Social/relay/usage 调用链、相关测试断言及 README/API/技术说明。
- 复用 Node 24.24.0 证据：`round007-typecheck-r4`、`round007-lint`、`round007-build-r3` 均退出 0；`round007-tests` 15/15、`round007-tests-r2` 11/11 通过。
- `round007-browser-r3` 的双端消息用例通过：逐条授权、实时改偏好后的自动答复、助手答案经草稿确认转发、反向提问、关系删除和用量。该文件另一用例当时失败，不将整批记为通过。
- 上述失败为尝试编辑启动 overlay 模型行；`round007-browser-r5` 改用原生界面新增 provider 并选默认模型，单项通过：本人/来信均 `spark-current`，Chat 预设工具和完整 system prompt 相同，包含共同内核及收件方偏好，不含本人私聊内容；个人/好友请求统计各 1。
- `round007-native-cancel-r2` 退出 0：实际主模型连接被取消，`replyCount=0`、`status=signed-out`。计量持久化/样本替换/重试/子会话和个人排除逻辑的定向检查已通过。
- 协调者本轮真实事务已阅 `TRANSACTION_RESULTS.json`：同输入 BASELINE → MODIFIED → ROLLBACK，收件方偏好为 false → true → false，共同内核为 false → true → false，工具数 0 → 33 → 0；三者普通私信调用 0、授权前调用 0、授权后调用 1、原请求引用正确。
- 回滚归档 SHA256 为 `f453ecb8f5f0a2dc32cf8cf7df101d8e90821b69dd5443d1d459d22a35fe6e90`，等于上一确认 Spec005 基线。来源 52 文件、原依赖 110860 文件、本机 DSH 相关 27 文件均无哈希变化。
- 证据目录：`/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad`；同四角色 `MODIFIED_FILE.tar`、`DIFF_FILE.patch`、`VERIFICATION.txt`、`ROLLBACK.sh` 由协调者继续归档本报告。

## Issues
无本次要求范围内的阻断问题。原生 `spark-model` 启动 overlay 不可直接编辑是现有约束，已通过原生新增 provider/设置默认模型验证实时使用，不改变产品行为绕过该限制。

## Regression Risks
验证使用临时双工作台、受控本机模型与浏览器；未验证收费模型、公开部署或 Windows，不作这些结果的承诺。来信可调用收件方所选预设的正常工具，授权提示已明确这一点；统一内核不代表共享账号、私人历史或对外开放任意 RPC。原名 `DeepSeekHarness`/`HarnessClient` 保留上游契约，`SparkHarness` 默认共同内核且尊重显式 `dshBin`。

## Required Rework
无。未执行 commit、push、部署或本机 DSH 修改。
