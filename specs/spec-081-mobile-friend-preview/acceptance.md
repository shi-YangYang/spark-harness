# Acceptance
## Result
PASS

## Spec Coverage
- 「我」「好友」「我的 Agent」「对方 Agent」由消息类型和方向决定，不用未读数推断。两种 Agent 预览去掉明确的排版标记。
- 非空草稿优先。草稿与提问不解析标记，预览不回写原文。无消息、无草稿时不增加提示。
- 摘要单行省略，姓名、账号、时间、未读和点击入口保留。未改搜索、发送、复制、申请或已读逻辑。

## Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 核对规格、实施报告、差异、列表与正文代码及定向测试。已有 Android 好友单测 7 类 27 例通过，调试包构建成功，未重跑。
- 对照隔离模拟器脚本、日志与截图：320dp、125% 字号下，同文的四种来源由无法区分到同屏可辨，三处未读仍各为 1。列表没有额外提问或模型调用。多行草稿、截断及未闭合标记由单测覆盖。

## Issues
无。

## Regression Risks
预览只取快照中可读的首行，长答复仍需进入对话查看原文。

## Required Rework
无。
