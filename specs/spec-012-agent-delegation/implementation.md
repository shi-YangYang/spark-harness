
# Implementation Report · 012
## A · 频道
实施者 implement_012_channels。旧接口先混排再分页且共用一个已读位；现由 src/relay/{contacts,messages,index}.ts 按 channel_messages 派生频道及索引，channel_reads 存独立水位，旧共同水位为下界。同一事务检查关系和频道。src/shared/{team,studio}.ts、src/studio/{routes,social}.ts 和 tests/relay.test.ts 增可选频道及协商。原有无频道调用保持，权限和 UI 留待后续。
S3。a-impl-relay 初跑 12/13；新增用例同端口原连接重开时 503。改为新临时端口、同一数据库及登录令牌，只有这条失败用例定向复测 a-impl-channel-reopen 通过；a-impl-types 通过。覆盖交错分页、双向未读、旧水位、重启、错频道和关系重建。无需修改连接策略。未调外部服务。

## B · 中转授权与任务协议
实施者 implement_012_grants。修改 src/relay/{contacts,http,index,messages}.ts、src/shared/team.ts、tests/relay.test.ts。task_access 用收件登录、关系、版本和切点决定当前授权。旧授权不迁入，agent_tasks 与明确携带 taskRevision 的 ask 同事务写入。只允许授权的登录处理与回复，注销或到期使授权失效，别的设备能撤销而不能直接接管。只有协商新协议的客户端才能接收任务，旧授权写返回 426。通知与 ETag 区分任务协议；旧历史和已完成结果保留。
S3：b-impl-relay 16/16、b-impl-types、b-impl-lint 和局部 diff 检查通过。C1 将处理旧中转的 agent_access_unsupported，确保禁用执行时普通聊天仍同步。未提前验收工作台或界面。
