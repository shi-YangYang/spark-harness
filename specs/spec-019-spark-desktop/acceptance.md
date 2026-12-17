# Acceptance

## Result
PASS

## Spec Coverage
独立验收 Agent 依据 Spec 019 A–C、Decision 027、实施报告、stages/d0.patch 和 d.patch 及现有证据审阅，未修改业务代码。开发、编译和独立工作台使用同一窗口。登录、退出、回收及独立中转边界符合要求。

## Validation
- Risk Level: S3
- Evidence Reviewed / Checks Performed: round027 的 desktop-verified、interaction、dev-before/after、desktop-start、desktop-studio、desktop-failure。macOS 实际窗口可输入 ab，关闭和终端中断均退出 0；两条失败路径退出 1 并释放本次资源。未打印本机登录链接。
- Docker 产物无 Electron，Caddy 到 6667 的 HTTPS 健康检查 200。构建、lint、类型检查及会话失效 E2E 通过。隔离副本 147/149，另两项内核完整性检查不允许依赖位于副本外；原目录单独复测 2/2 通过。

## Issues
未发现需要返工的问题。

## Regression Risks
首轮独立验收时旧实例仍占用 6666，验证了回退端口 54340。首轮未验证其他操作系统或中文粘贴；桌面主进程、Electron 运行时仍需随基础安装升级。

## Required Rework
无。

## 首次切换 · FAIL（已解决）
独立验收通过的是 6666 被占用的场景。切换后发现默认 6666 主文档加载失败，复现见 rework.md，复验结果如下。

## 返工 1 独立复验 · PASS
独立验收 Agent 审阅 r0.patch、r.patch、修订后的启动链与 round027 证据。默认 6666 可用与占用两条路径通过。窗口连接只在 6666 启用，匿名请求 403，状态和 SSE 为 200、WebSocket 101。桌面传输测试 5/5、运行检查 E2E 2/2，中文草稿粘贴和清空已实测。关闭和终端退出均释放本次服务，独立中转不含 Electron。

用户授权切换后，原数据目录的工作台、中转与桌面已正常运行。确认原数据库文件、工作台锁和健康检查 200，无登录链接。与计划第 6 步的差异：本机隔离验证完成后先恢复原数据目录的桌面，再以实际运行证据做独立复验；验收者没有操作真实进程。

剩余边界：未验证 Windows/Linux，临时窗口来源不保证跨启动保留页面临时状态。无需返工。
