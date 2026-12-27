# Plan 110 · 中文称呼后可直接申请或改选好友
## 实施
1. 在 web/src/friends/handoff/friend-address.ts 比对 src/studio/friend-conversations.ts 的现有边界，局部调整草稿识别。必要时适配 FriendDock.tsx 的原子替换，不能多打一处空格或丢失标点。
2. 维护 tests/friend-address.test.ts 和必要的现有浏览器回归。协调者在本机两个工作台、同名账号、真实输入和选择器下核对换人与确认申请。
## 验证与风险
S2。当前草稿解析与好友选择器共享约束；保留对冲突、引用及改稿的判断，严禁扩展实际委托权限。无持久化变化。
