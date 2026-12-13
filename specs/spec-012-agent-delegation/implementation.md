
# Implementation Report · 012
## A · 频道
实施者 implement_012_channels。旧接口先混排再分页且共用一个已读位；现由 src/relay/{contacts,messages,index}.ts 按 channel_messages 派生频道及索引，channel_reads 存独立水位，旧共同水位为下界。同一事务检查关系和频道。src/shared/{team,studio}.ts、src/studio/{routes,social}.ts 和 tests/relay.test.ts 增可选频道及协商。原有无频道调用保持，权限和 UI 留待后续。
S3。a-impl-relay 初跑 12/13；新增用例同端口原连接重开时 503。改为新临时端口、同一数据库及登录令牌，只有这条失败用例定向复测 a-impl-channel-reopen 通过；a-impl-types 通过。覆盖交错分页、双向未读、旧水位、重启、错频道和关系重建。无需修改连接策略。未调外部服务。
