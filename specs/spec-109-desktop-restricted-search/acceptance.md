# Acceptance
## Result
PASS

## Spec Coverage
撤权后保留 17 行草稿。普通及反向申请两组各 6 种窗口，查找「三楼」时高亮和整行答复均可见。568×320 历史区从 4px 增至 111px，900×600 反向申请时从 16px 增至 144px。Esc 后原稿未变，复制和对应方向的申请入口均可点击；从复制按钮打开查找时焦点还给该按钮。

## Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 独立审阅布局、焦点、命中行定位与回归用例；核对构建记录、最终 4 项浏览器回归、双工作台脚本、前后矩形与截图，未重复运行。复制仅在点击后发生且全文一致；查找和退出未增加消息、申请、授权或模型调用。

## Issues
无。

## Regression Risks
极短窗口查找时暂收非焦点操作，退出后仍可滚动或回到最新。仅补偿缩窗丢失的行距，不重新选中已滚离的命中。证据限本机隔离 Chrome 和受控模型。

## Required Rework
无。
