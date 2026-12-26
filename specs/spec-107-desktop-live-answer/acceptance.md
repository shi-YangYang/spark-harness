# Acceptance
## Result
PASS

## Spec Coverage
仅跟随末尾时，已显示的本人提问紧接收到方向和 replyTo 匹配、实测超过一屏的答复，才一次定位到开头。跳到最新后不重放；短答、迟到的旧答和空对话收到提问仍跟随末尾。查找、回看和遮挡保留原规则。

## Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 独立审阅 History、虚拟列表、变更及用例，核对构建、类型、定向 lint 和 9 项浏览器回归通过记录，未重跑。
- 核对本机隔离双工作台环境的脚本、截图和日志。由测试账号经中转回传 45 项清单；标题从视口上方 642px 移到区内 27px，首项可见，草稿与焦点保留，回执为 0。跳到末尾后看到第 45 项，后续短答自动跟随，两次答复共两次回执，无额外任务。

## Issues
无。

## Regression Risks
验证限于桌面显示与已读行为，对端为受控客户端，未调用真实模型。

## Required Rework
无。
