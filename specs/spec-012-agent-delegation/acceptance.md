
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
