# Acceptance

## Result
PASS

## Spec Coverage
- 25 人回环实测：修复前收到回复后首行仍是 @peer24；修复后无需触摸，@peer01 立即居首，显示预览与未读。
- 中段收到 @peer02 回复后，@peer21 至 @peer17 五行坐标均未变。手动返回顶部依次为 @peer02、@peer01，各有 1 条未读。
- 仅普通未追加分页的好友目录在静止、首行零偏移且关系 ID 改变时跟随。搜索、分页、位置恢复及其他目录沿用原逻辑。

## Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 审阅实现报告、差异、共享组件调用及窗口与好友测试。核对 55 项定向单测与调试包构建通过记录、模拟器前后脚本、日志和截图，未重跑。两次预设回复之外未见额外发送、历史请求、已读写入或模型调用。

## Issues
无。

## Regression Risks
模拟器覆盖 320dp、125% 字号；滑动中、偏移 1px 和同名关系由单测覆盖。授权路径未改动，模拟器脚本未单独断言授权计数。

## Required Rework
无。
