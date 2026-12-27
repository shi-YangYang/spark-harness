# Plan 097 · 好友模式已经指名时直接申请访问
## 实施
1. 在 web/src/friends/handoff/FriendDock.tsx 的未绑定和已绑定入口复用 RequestAccess 及原有友好状态。账号依据现有受限的 friendDraftAddress 和绑定快照，不新增文本解析器。仅必要时调整 friend-dock.css 或 RequestAccess。
2. 保留 tests/e2e/inbox.spec.ts 原来对未授权的覆盖，按原意验证用户现在能对正确的好友申请，并补齐直接相关的主动和非主动场景。协调者进行双工作台的真实入口检查。
## 验证与风险
S2。复用已存在的明确动作，不改变接口和授予权限的路径。重点是防止误选及输入框意外发出原文，无迁移。
