# Acceptance
## Result
A、B、C、D 分别独立验收 PASS。
## Spec Coverage
A：系统名称、图标、启动退出、缓存复用和原始依赖保护。
B：个人工作区免登录；按本机开发目录单独配置真实测试成员，未改变正式账号和管理后台的密码策略。
C：Windows 桌面名称、多尺寸图标、开发与安装入口分流、任务栏标识及开发账号配置说明。
D：两平台共用的源码开发入口默认提供本机测试成员，取代之前需要手动配置的步骤。
## Validation
- A · Risk Level: S3（本地启动和共用 Mac 图标生成）。原生桌面在隔离目录实际启动，AppKit 名称及 Dock 项 AXTitle 都从 Electron 变为 Spark Harness，应用标识为 com.sparkharness.desktop.local。实截图确认浅色底板、留白和完整火焰；两次桌面退出码均为 0。
- ICNS 像素、标识和缓存复用定向用例 1/1。首次用例漏导入 dirname，已补齐。Electron 原始 Info.plist、ICNS 和 Web Logo 的 SHA-256 不变。类型检查通过；定向 lint 首次发现脚本内 Node 全局量未声明，改显式导入后通过。
- B · Risk Level: S3（认证和持久化）。账号、桌面、钉钉定向测试 20/20。前端构建、类型检查、定向 lint、工作台 TypeScript 编译及隔离中转打包测试通过。
- 隔离浏览器经真实工作台、中转和 SQLite：配置同一测试身份，修改前被表单阻止、接口 400；修改后本地登录 200，错误口令 401，其他账号仍拦截三位口令。退出后个人工作区继续可用。
- 编译桌面与独立中转在 NODE_ENV=development 下均拒绝相同输入（400），未创建测试账号。首次外部 Python SQLite 检查未能打开临时库，调整为显式临时目录及项目的 node:sqlite 后通过。
- 本机仅在开发目录创建 111 普通成员。移除初始口令配置后重启回环中转仍可登录，验证后已退出，测试会话为 0。
- C · Risk Level: S3（桌面启动与共用图标）。读取 Electron 44.8.0 官方 Windows x64 运行时与本地副本。模拟 Windows 启动时所选文件从 electron.exe 改为 Spark Harness.exe，产品名与文件说明均为 Spark Harness。ICO 包含 16、24、32、48、64、128、256 像素图标，原件哈希未变。
- 窗口模拟确认开发与安装版分别使用独立 AppUserModelID，不用透明 Logo 覆盖原生图标。桌面定向测试 3/3、类型检查、定向 lint、宿主编译通过。共享图标调整后，Mac 实际 Dock 名称和图标保持正确，开发账号登录 200，退出码 0。
- D · Risk Level: S3（认证与持久化）。对临时空目录运行 npm run dev，复用已有构建资源，以 Chromium 代替 Electron 操作实际表单。修改前没有成员、登录接口 400；修改后成员 111 登录 200，错密 401，退出无残留会话，不创建用户配置文件。个人工作区继续免登录。
- 本机成员定向测试 2/2（包括自定义身份、保留改密与停用、非回环和独立中转），类型检查和定向 lint 通过。临时编译桌面宿主和从 Docker 输入构建的独立中转均未带默认数据，设置 NODE_ENV=development 并提供旧开发配置仍拒绝短密码，两库均无该账号。安装版和外部连接按代码分流审阅，不作为实机测试。
- 独立验收者审阅代码和上述执行证据。
## Issues
无。
## Regression Risks
Windows 只在 Mac 上读取真实程序资源并模拟启动和窗口配置，未在 Windows 真机观察任务栏、登录或运行安装包。未构建安装包。
## Required Rework
无。
