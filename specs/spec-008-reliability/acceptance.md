# Acceptance
## Result
按已完成的轮次记录；长时运行结果单列。

## 01 · PASS — 独立中转包
- Spec Coverage：独立验收核对发布清单、导入链、Docker 输入与双语说明。输出为 12 个必要文件，依赖仅 zod。
- Validation：S3。污染重建 1/1，发布第二次重命名失败时原包和数据恢复；本机 Docker 构建、非 root 容器健康检查与注册/快照/退出通过。
- Issues / Required Rework：无阻断项。
- Regression Risks：备份不自动回收；两次重命名之间进程被强杀时须从备份人工恢复。

## 02 · PASS — 有界停服
- Spec Coverage：独立复核中转与工作台停机、SSE、重复信号和 SQLite 时序。
- Validation：S3。中转测试 5/5 与定向类型检查通过。SIGTERM 探针 11.219 → 3.010 秒，均退出 0，数据库检查正常。
- Issues / Required Rework：无。Regression Risks：3 秒是连接缓冲窗口，不是强杀事务或加密计算的期限。

## 03 · PASS — 旧窗口隔离
- Spec Coverage：从界面到中转历史、已读和删除均传递关系 ID，拒绝旧操作，不撤销新关系授权。
- Validation：S3。两组对照均保留 1 条未读和新关系，定向 6/6、Chrome 2/2、类型检查、TS/Web 构建通过。
- Issues / Required Rework：无。Regression Risks：旧 SDK 省略 ID 仍按当前关系处理；需先更新中转。
