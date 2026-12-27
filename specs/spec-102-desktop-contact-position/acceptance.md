# Acceptance
## Result
PASS

## Spec Coverage
- 21 人双工作台中，@guest26 置顶后，@guest25 的鼠标浏览与键盘焦点偏移分别保持 180px、189px，修复前均跳至 1135px。
- @guest26 本人置顶时焦点可见；两种键盘场景按回车均打开原目标。手动回顶后新首行可见，滚动值为 0。
- 重排未触发界面读写、开聊或模型调用，未读保留到主动打开。搜索、筛选、返回和关系失效仍走原有逻辑。

## Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 核对规格、实施报告、补丁、中转排序、好友目录与键盘处理、回归用例、双工作台脚本、日志及截图。已有定向浏览器测试 4/4 通过，Web 构建和类型检查成功；未重复执行。

## Issues
无。

## Regression Risks
读位校正只作用于已滚离顶部的好友目录。锚点消失或可见行全部置顶时由浏览器处理，首屏优先显示最新活动。

## Required Rework
无。
