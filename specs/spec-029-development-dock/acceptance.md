# Acceptance
## Result
A、B 分别独立验收 PASS。
## Spec Coverage
A：系统名称、图标、启动退出、缓存复用和原始依赖保护。
B：个人工作区免登录；按本机开发目录单独配置真实测试成员，未改变正式账号和管理后台的密码策略。
## Validation
- A · Risk Level: S3（本地启动和共用 Mac 图标生成）。原生桌面在隔离目录实际启动，AppKit 名称及 Dock 项 AXTitle 都从 Electron 变为 Spark Harness，应用标识为 com.sparkharness.desktop.local。实截图确认浅色底板、留白和完整火焰；两次桌面退出码均为 0。
- ICNS 像素、标识和缓存复用定向用例 1/1。首次用例漏导入 dirname，已补齐。Electron 原始 Info.plist、ICNS 和 Web Logo 的 SHA-256 不变。类型检查通过；定向 lint 首次发现脚本内 Node 全局量未声明，改显式导入后通过。
- B · Risk Level: S3（认证和持久化）。账号、桌面、钉钉定向测试 20/20。前端构建、类型检查、定向 lint、工作台 TypeScript 编译及隔离中转打包测试通过。
- 隔离浏览器经真实工作台、中转和 SQLite：配置同一测试身份，修改前被表单阻止、接口 400；修改后本地登录 200，错误口令 401，其他账号仍拦截三位口令。退出后个人工作区继续可用。
- 编译桌面与独立中转在 NODE_ENV=development 下均拒绝相同输入（400），未创建测试账号。首次外部 Python SQLite 检查未能打开临时库，调整为显式临时目录及项目的 node:sqlite 后通过。
- 本机仅在开发目录创建 111 普通成员。移除初始口令配置后重启回环中转仍可登录，验证后已退出，测试会话为 0。
- 独立验收者审阅代码和上述执行证据。
## Issues
无。
## Regression Risks
本机 macOS 验证，不代表安装包或 Windows 实测。未构建安装包。
## Required Rework
无。
