# Rework · Spec 047

## 独立验收未通过 · 416dcbb08f19

### Result
FAIL

### Spec Coverage
- 新会话、已有会话和好友输入均恢复正文与发送图标可见；新会话单击仅提交一次。
- 附件提示与移除入口可见，旋转保留草稿及附件，竖屏恢复模型和预设入口。
- 好友隐私提示、撤权隐藏输入、回答问题及停止任务均有有效证据。
- **功能需求 2 未满足：低高度布局破坏了原有键盘回车换行。**

### Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 只读审查冻结候选、Spec、Decision、实施报告、补丁、相关源码与测试，以及原生模拟器日志、截图和接收端结果。未修改文件或重跑测试。
- 既有构建成功，11 套 71 项单测通过，Lint 0 errors、13 warnings、3 hints。
- `a047-after2-stop` 证实停止成功，收键盘后显示“已停止”，草稿未发出。
- `a047-lines-original` 与 `a047-lines-compact` 同脚本对照确认下述回归。

### Issues
**阻塞：Android KeyEvent ENTER 在低高度编辑器中不再插入换行。**

复现：Android 14、320dp 短边、字号 130%、横屏开启键盘，已有会话输入 `ReviewDraft`，Gboard 回车后输入 `NextLine`，再输入空格、KEYCODE_ENTER 和 `Separate`，旋转回竖屏发送。

- 原包接收端：`ReviewDraft\nNextLine \nSeparate`
- 候选接收端：`ReviewDraft\nNextLine Separate`

两次 Gboard 软回车均正常；只有候选丢失 KeyEvent 换行。竖屏截图与实际接收内容一致，不是无障碍读取误差。`a047-after-chat`、`a047-after2-chat` 也复现相同问题。

`EditorLayout.kt:34` 将 `singleRow` 映射为 `1..1`，`Composer.kt:85` 直接传给 `BasicTextField.maxLines`，把一行可见的布局要求耦合到了编辑行为。`WindowTest.kt:17` 当前恰好固化了该配置，无法证明多行输入兼容。

### Regression Risks
三个编辑入口共用该策略，均存在同类风险。自定义回答模态 Sheet 的键盘遮挡属于独立布局问题，非本次共用 Composer 返工范围；现有证据能证明收键盘后可提交，不足以单独证明其首次引入版本。

### Required Rework
1. 在共用编辑器分离可见高度与多行编辑语义，保留一行可读及完整操作按钮，同时恢复原有回车输入。
2. 更新 JVM 断言，避免把 `maxLines=1` 当作目标行为。
3. 定向复验同一换行脚本，要求软回车与 KEYCODE_ENTER 均保留换行，旋转后草稿和接收端正文均与原包一致；已有会话仅提交一次且不新建会话。

### 返工约束

修复共享编辑器高度与输入语义的耦合。不要拦截每一次按键模拟输入，不要限制文本长度到单行，不做额外自动提交，不改变审批、消息分发和隐私逻辑。保留已可用的编辑高度和导航恢复。模态表单遮挡另行处理。
