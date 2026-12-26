# Acceptance
## Result
PASS
## Spec Coverage
- 同名中精确匹配 @账号、唯一姓名结果均可回车打开原对话；返回保留搜索词并聚焦原联系人。
- 空查询、多个结果、非好友操作、账号歧义、筛选排除、输入法及组合键不触发。长按不申请、不发送草稿，也不弹出查看申请或聊天设置。
- 复用好友列表的匹配与打开逻辑，团队搜索未接入此操作。方向键、Esc、好友模式及分享保留原行为。
## Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 独立审阅规格、差异、焦点链路、回归用例及隔离验证脚本和日志。基线唯一结果未打开；Web 构建成功，Chrome 定向用例 4 项通过。核对 macOS Electron 菜单、Cmd+F、长按与返回记录及两张截图：打开 @lin 后申请未提交，草稿原文可编辑，无意外写入或模型调用。未重复执行。
## Issues
无。
## Regression Risks
输入法以组合事件和键码模拟，未在 Windows 实机验证；离线限制按原有路径审查。
## Required Rework
无。
