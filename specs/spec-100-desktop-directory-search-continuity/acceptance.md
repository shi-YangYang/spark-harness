# Acceptance
## Result
PASS
## Spec Coverage
- 双工作台中，@lin 移除好友后旧聊天关闭。修复前续输只剩 ng，匹配两位同名好友；修复后 @cha 续输为 @chang，仅剩正确账号。已聚焦的 @chang 行也不再失焦。
- 两种情形均未自动打开、申请、发送或标为已读。按 Enter 后才打开 @chang，记录中仅有历史查询。
- 聊天中被移除仍清空搜索并回到输入框。主动返回、取消搜索、未读筛选和键盘选人回归通过，聚焦未读行不改变未读数。
## Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 独立审阅差异、关系清理与焦点逻辑、inbox 用例、双工作台脚本及前后日志和截图。已有 build:web 成功，定向 Playwright 4 项通过，未重复执行。
## Issues
无。
## Regression Risks
焦点判断依赖通讯录根节点类名。关系仍按 friendshipId 失效，空草稿筛选清理先于焦点判断，弹窗保护不变。
## Required Rework
无。
