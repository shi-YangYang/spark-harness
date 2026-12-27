# Acceptance
## Result
PASS

## Spec Coverage
- 隔离 macOS Electron 44.8.0 通过原生菜单进入好友。申请前、刚申请、重新进入等待中及编辑草稿时，Esc 均返回 @lin 行，查询和草稿保留。关闭设置只退一层，连续回车仅提交一次申请，未发送已读回执或消息，也未调用模型。
- 申请按钮禁用前同步聚焦当前聊天面板，回执不追焦。局部 Esc 复用列表返回，保留查找、审批弹窗、编辑器和消息反馈的处理顺序。

## Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 独立审阅规格、差异、实施报告、关联代码和测试，核对 Electron 脚本、前后日志及截图。已有 build:web 成功，5 项浏览器回归通过，覆盖 503 后重试、请求在途返回、异步获准不抢焦点、分层关闭和窄屏消息时间。未重复运行。

## Issues
无。

## Regression Risks
输入法用合成事件验证；复制反馈的 Esc 按消息时间共用分支审阅，未单独实测。

## Required Rework
无。
