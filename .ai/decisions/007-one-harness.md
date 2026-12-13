# 一个 Spark Harness，不按消息来源分SDK
## Context
用户明确否定个人SDK与好友SDK分叉，要求好友或好友Harness直接与自己的Harness通信，同时保留各人的个性化。
## Decision
废止Decision006和此前规格中“好友用原内核、空persona、专属sdk-minimal”的实现边界。统一默认Spark内核与正常能力，消息路由进入接收方自己的Harness；来源标签仅用于会话/计量，不能改变SDK实现。
保留各人数据、配置和会话归属，以及原消息授权/关系校验。共享内核不等于跨用户共享私密历史或任意远程RPC。
## Consequences
接收方执行须读取其最新个性化，不再清空persona生成另一个助手；文档和旧隔离测试需按新契约更新。默认内核已通过的适配与完整性证据继续有效。
