# Plan 104 · 申请前后都能从好友对话按 Esc 返回
## 实施
1. 在 web/src/friends/FriendChat.tsx 的现有导航边界处理局部非编辑操作，用已有 RequestAccess 提供的动作时机交接。仅处理本会话明确操作，避免改变个人会话或好友历史中的局部操作。
2. 同步更新 tests/e2e/inbox.spec.ts，覆盖申请、延迟、关闭优先级和键盘返回等路径；协调者用 macOS 隔离 Electron 和本机中转复核。
## 验证与风险
S2。焦点、原生编辑器和覆盖层共享 Esc；重点避免一次 Esc 穿透、多做动作或回执到达时切走焦点。无持久化改变。
