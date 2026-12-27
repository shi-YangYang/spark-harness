# Plan 099 · 好友模式展开后先看到人和答复
## 实施
1. 在 web/src/friends/handoff/friend-tool-progress.ts 现有可信回执判读处提取有限业务字段，避免 UI 再解读来源或二次推断。FriendTool.tsx 与 friend-tool.css 只处理显示和原有检视动作，优先复用宿主。
2. 更新 tests/friend-tool-progress.test.ts 及有必要的定向界面检查；协调者使用两台隔离工作台、本机受控提供端，对比查好友、联系与查收三条真实轨迹。
## 验证与风险
S2。涉及展示模型、组件和样式，重点防止显示与工具真实状态相反、泄漏不相干的答复、误把正文作为操作。无接口和数据变化。
