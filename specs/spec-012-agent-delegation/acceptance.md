
# Acceptance · Spec 012

## A · PASS
独立验收 accept_012_channels。
- Spec Coverage：服务端先按频道过滤再分页，按关系、收件人和频道推进已读。新快照、SDK 与 Studio 参数一致。
- Validation：S3，审阅代码、测试与日志。初跑 12/13，重启相关的 503 由新端口、同数据与令牌定向复测通过；类型检查通过。
- Issues / Regression Risks：无阻断。旧客户端未传频道时仍推进共同下界，符合兼容约定。B–E 不属于 A。
- Required Rework：无。

## B · PASS
独立验收 accept_012_grants。
- Spec Coverage：收件方向、登录、版本、关系独立校验。旧授权和问答不升级，关闭/重开/注销/过期原任务不复活，普通消息与已投递结果保留。幂等、通知和凭据边界符合要求。
- Validation：S3。只读审阅协议、SQL、测试和 b-impl-* 证据，16/16、类型与定向 lint 通过。
- Issues / Regression Risks：无阻断。工作台升级提示和实际执行由后续 C/D 验收。
- Required Rework：无。

## C1 · FAIL
独立验收 accept_012_local。
- Spec Coverage：正常路径和 C1 迁移通过；存储异常时撤权、退出和认领不符合要求。
- Validation：S3，审阅 diff（含 task-grants.ts）与实施记录，另用 Node 24.24.0、内存 SQLite、合成授权及模拟 TeamClient 做故障注入。两次诊断捕获异常后均退出 0，不是行为通过。
- Issues：BEFORE DELETE ON local_task_grants 抛错后，撤权仍保留授权并执行下一任务，退出未取消在途任务且结果送达；BEFORE UPDATE 认领异常从 finally → #pump 逃逸成 unhandledRejection。详见 rework.md。
- Regression Risks：删除好友、登录失效同根因；仅调整 SQL 先后不能保证重启安全。
- Required Rework：C1-R1，先在本机停止与失效，独立尝试远端撤权，认领失败可见且不执行。

## C1-R1 · FAIL（存储复验通过，重连有阻断）
独立验收 accept_012_local_storage。
- Spec Coverage：原存储异常已修复；常规消息隔离与停止、重发通过。离线撤权时仍可误启动，违反功能需求 2。
- Validation：S3，审阅 6 个故障场景三态 0/6 → 6/6 → 0/6 和相关 33/33；另以 Node 24.24.0、内存 SQLite 和模拟 TeamClient 观测延迟快照，诊断退出 0 不代表通过。
- Issues / Regression Risks：重连收到 online 后、首个刷新事件前，旧快照可能启动一次已撤销的任务；即使随后中止投递，也可能产生费用或操作。
- Required Rework：C1-R2，连接切换后只接受重新同步的任务和授权。

## C1-R2 · PASS
独立验收 accept_012_reconnect。
- Spec Coverage：本机同意、消息隔离、先认领、停止与重发符合要求。旧连接响应与异常不再覆盖新同步。无首帧可恢复；已撤销零认领、零执行、零投递；仍有效时重新核准并执行一次。
- Validation：S3，独立审阅实际 diff、测试与原始记录。重连 0/2 → 2/2、社交及 HTTP 44/44，类型修正后定向 2/2、类型、lint、diff 均通过。存储故障三态为 0/6 → 6/6 → 0/6。
- Issues / Regression Risks：无阻断。C2 才验原生连续会话和工具，D 验界面。
- Required Rework：无。

## C2 · FAIL（原生子会话结算与连续性）
独立验收 accept_012_native。
- Spec Coverage：原生模型、偏好、工作区、审批、撤权和重启已通过；同一授权的子会话延后结束时追问丢失上下文，违反需求 3。
- Validation：S3，审阅实现与证据，另用真实 Chromium、隔离工作台、回环模型和合成账号在本机批准一次纯文字助手。c2-accept-late-child 退出 1，主回合已返回“主回合完成：蓝风铃”，追问的原生消息却无上轮 assistant，侧栏两个同名会话。c2-accept-late-child-trace 诊断退出 0，确认迟到通知引起多余 blocked 回合。
- Issues / Regression Risks：结算通知让有效检查点被丢弃。不能通过忽略其他所有回合放宽隔离。
- Required Rework：C2-R1，区分本任务的原生收尾与无关输入，保留主回合且不重复执行或投递。

## C2-R1 · PASS
独立验收 accept_012_direct_native。
- Spec Coverage：收件人一次授权后使用自己的原生 Agent，不再逐次核对，不代批宿主请求。仅清理本轮已核实的子会话通知，仍校验完整主回合。撤权、停止与混入私人输入使任务失效。
- Validation：S3。只读审阅 diff、新文件、原生生命周期和 c2r1-* 证据。原生 2/2、工具 3/3、类型、定向 lint、构建通过。同会话两条任务两次送达，迟到助手不再中断追问；等待助手期间撤权零写入、零回复。关闭收件页面仍能直接完成授权便签任务，普通聊天不推理，真实临时旧库升级和重启接续通过。
- Issues / Regression Risks：无阻断。混入私人输入及未知通知用模拟数据，未读取真实用户数据或调用外部模型。发件工具和界面后续单独验收。
- Required Rework：无。
