# 好友模式只提供好友工具
## Context
全量回归时启用自动电脑操作的桌面使好友预设实际多出一个工具。
## Decision
好友模式只向模型提供 list_friends、ask_friend_agent 和 get_friend_reply。更严格的既有授权仍生效。个人工作台是否开启自动电脑操作继续按 Decision 049。
## Reason
好友交互不需操作电脑。自动启用不应改变预设的工具范围。
## Alternatives
不更改普通工作台默认设置，不放宽原测试，不以提示词代替限制。
## Consequences
按原预设交互，不迁移数据，不申请权限，不减少用户正常个人会话的工具。
