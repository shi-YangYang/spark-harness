# Acceptance
## Result
PASS
## Spec Coverage
两种选择器都在申请按钮禁用前将焦点移回原搜索框，保留查询。获准后按 ↓ 可到达同一账号，再按回车才填入个人输入框或好友草稿。异步回执不重新聚焦，主聊天入口的失败恢复不变。
## Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 独立审阅规格、实施报告、差异与调用链。核对 Web 构建记录和 7 项通过的定向 E2E，涵盖同名改搜不抢焦、申请失败、长按回车、授权失效和草稿冲突；未重复执行。
- 对照双工作台脚本、日志和截图：修复前两处焦点均落到 BODY，修复后申请与获准时均停在搜索框，保留 @lin。每个场景仅申请 1 次，发问和额外模型调用均为 0。
## Issues
无。
## Regression Risks
拒绝、关系重建及关窗后的迟到回执按代码路径核对，未逐项实测。选择器仅在主动申请时聚焦，不监听授权变化。
## Required Rework
无。
