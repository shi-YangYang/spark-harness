
# Implementation Report · 012
## A · 频道
实施者 implement_012_channels。旧接口先混排再分页且共用一个已读位；现由 src/relay/{contacts,messages,index}.ts 按 channel_messages 派生频道及索引，channel_reads 存独立水位，旧共同水位为下界。同一事务检查关系和频道。src/shared/{team,studio}.ts、src/studio/{routes,social}.ts 和 tests/relay.test.ts 增可选频道及协商。原有无频道调用保持，权限和 UI 留待后续。
S3。a-impl-relay 初跑 12/13；新增用例同端口原连接重开时 503。改为新临时端口、同一数据库及登录令牌，只有这条失败用例定向复测 a-impl-channel-reopen 通过；a-impl-types 通过。覆盖交错分页、双向未读、旧水位、重启、错频道和关系重建。无需修改连接策略。未调外部服务。

## B · 中转授权与任务协议
实施者 implement_012_grants。修改 src/relay/{contacts,http,index,messages}.ts、src/shared/team.ts、tests/relay.test.ts。task_access 用收件登录、关系、版本和切点决定当前授权。旧授权不迁入，agent_tasks 与明确携带 taskRevision 的 ask 同事务写入。只允许授权的登录处理与回复，注销或到期使授权失效，别的设备能撤销而不能直接接管。只有协商新协议的客户端才能接收任务，旧授权写返回 426。通知与 ETag 区分任务协议；旧历史和已完成结果保留。
S3：b-impl-relay 16/16、b-impl-types、b-impl-lint 和局部 diff 检查通过。C1 将处理旧中转的 agent_access_unsupported，确保禁用执行时普通聊天仍同步。未提前验收工作台或界面。

## C1 · 本机授权和队列
实施者 implement_012_local。新增 src/studio/task-grants.ts 并调整 social、routes、answer-job、shared/studio、friend-conversations、friend-tools、profile、responder 及相关 social/studio-http/local-model 测试。删除只供代答拼接背景的 agent-history.ts。授权单独绑定中转、账号、关系、好友、工作区与版本，先持久认领后执行。停止、撤销、退出、移除、失联及重复投递不重放。工作台只重发本登录已生成的原结果，失败/停止/已认领无结果不会永远挂在待处理队列。本人好友模式保留明确确认和按会话查收。
S3：c1-impl-social-http 首跑 34/35；旧中转误报工作台过旧，已前置能力检查。c1-impl-access-correction 7/7，含本机授权写入失败；类型和定向 lint 通过。测试为临时账号、回环及受控 responder。C2 将接入原生会话和工具，此处仍禁工具。D 用 taskAccessSupported、localTaskAccess，未协商频道时不发共同已读。旧 auto 仅留空占位，旧写固定 426。发件端 pending 只代表尚未收到结果，不推断执行或成功。

## C1-R1 · 授权存储异常返工
新实施者 rework_012_local_storage。src/studio/social.ts、task-grants.ts 和 tests/social.test.ts。撤权、删除、注销和到期先切断执行与投递再清理，远端操作和本机清理分别报告。同步只重试删除，不回载失败记录。认领失败不执行和不推进，提示本机存储问题。两处均无法保存撤销时提示重启风险。
S3：新增 6 个内存 SQLite 故障场景，在原 C1、修复版、原 C1 回滚副本分别为 0/6、6/6、0/6（退出 1、0、1）。相关既有社交和 HTTP 用例 33/33，定向 lint、类型、diff 通过。补充证据 round012/c1r1。未触及 C2 工具。

## C1-R2 · 重连同步
新实施者 rework_012_reconnect。src/studio/social.ts 将刷新、状态与合并标志绑定连接。只有本次连接完成待处理和快照同步后才允许认领、预览及投递。重连主动同步，不等首条事件；断线保留聊天，旧响应或异常无效。tests/social.test.ts 加乱序与无首帧回归。
S3：c1r2-before 0/2；c1r2-after 2/2，c1r2-social-http 44/44。测试回调初次类型检查 TS2722，收窄类型并增强断言后 c1r2-after-scope 2/2、类型、lint 与 diff 通过。离线撤销的任务零认领、零执行、零投递；授权有效者在重新同步后执行并送达一次。
