# Acceptance · 011

## A · FAIL
- Spec Coverage：账号保留、敏感项重置、申请账号与触控高度合格；320×568 通讯录昵称叠到时间。
- Validation：独立验收，S2；对照 diff、Web 构建、双端测试 1/1、a-screen.stdout、screens/a1-compare.png，未重跑。
- Issues / Regression Risks：.spark-identity 横排换行规则在纵排仍生效，两个 .spark-grow 各横溢 54px，页面本身无横滚。
- Required Rework：A1 限制昵称边界，保留完整账号；以窄屏有时间和状态的长条目验收。

## A1 · PASS
- Spec Coverage：登录切换保留账号、清空敏感字段；申请和通讯录长账号完整显示。原重叠已解决。
- Validation：新的独立验收者审阅 diff、双端用例、构建与 a1-bounds、a2-320。320、420、421、840、1366 均无内部横溢，间距最小 8px。
- Issues / Regression Risks / Required Rework：本轮无阻断。用户中途新增的登录窗口与拆分好友页另行实施。
