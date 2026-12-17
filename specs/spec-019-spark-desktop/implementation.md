# Implementation Report

## Summary
原入口只初始化本地服务和工作台，最后打印带凭据的登录地址；`--no-open` 并不会创建桌面。现在由 CLI 管理独立的 Spark Harness 窗口和服务。窗口显示、主文档成功加载且原有扩展读取本机状态成功后才报告「桌面已启动」。启动失败不回退到浏览器。工作台关闭或终端退出时回收本次启动的资源。

## Files Changed
- `src/main.ts`、`src/desktop/index.ts` 与 `src/studio/index.ts`：复用原入口、校验本机地址和管理进程。
- `scripts/workbench/desktop/{main,access}.cjs`：窗口、菜单、图标、私有登录、来源限制与生命周期。
- `package.json`、锁文件、`scripts/build-kernel.mjs`：锁定 Electron 44.8.0，不复制桌面运行时到内核。
- `tests/desktop.test.ts`、`web/src/team.ts`、`tests/e2e/inbox.spec.ts`：访问边界测试和登录失效提示。同步中英文 README、配置示例和技术栈。

## Important Decisions
见 Decision 027。保留原工作台的服务与数据，界面不再要求用户打开网页登录。签名入口只经子进程管道，由桌面主进程换取临时 HttpOnly Cookie，不写入 Chromium 的地址与浏览历史。渲染器沙箱、上下文隔离和 Web 安全保持开启。中转无需 Electron；安装目录的启动器不由更新包替换。

## Validation
- Risk Level: S3，涉及构建、CLI、认证入口和进程管理。实施方完成定向 diff 和两个 CJS 文件语法检查；协调方使用 round027 隔离副本验证。
- `npm run lint`、`npm run typecheck`、`npm run build` 通过；内核语法与 SDK 握手通过，产物中无 Electron 运行时。`npm test` 隔离目录 147/149；另两项要求依赖真实路径在项目内，副本软链不满足，原仓库仅复测 `tests/kernel-integrity.test.ts` 2/2 通过，未放宽检查。会话失效提示 E2E 1/1。
- macOS 隔离实测：旧版只输出链接；新版在默认端口被占用时切至 54340，显示标题 Spark Harness、「探索星火」及输入框，输入 ab 可见，未发送。关闭窗口退出 0，释放中转 6667，临时启动目录为零。
- 源码 dev、编译 start、studio 均能显示桌面，Ctrl+C 正常退出，不显示登录地址；studio 未启动本机中转。模拟固定端口占用及无法创建窗口配置目录，均退出 1 并释放锁、中转及本次资源，不覆盖原有文件或占用者。
- 独立 Docker 镜像排除桌面文件和 Electron；回环 Caddy 证书校验、管理入口 401/200、健康检查 200、内部 6667 无直连映射。

## Known Limitations
只在 macOS 实机验证。验证了键盘输入，未确认远程工具的中文粘贴行为。未验证 Windows/Linux 窗口、未发出真实模型请求、未修改本机 DSH，未提交或部署。

## Remaining Questions
无。

## 切换时的补充证据
真实 `npm run dev` 的初次切换失败；临时数据复现，原实例已正常退出。返工前本机 6666、6667 均未运行。原因和复验要求见 rework.md。

## 返工 1 · 默认端口
- 移除无效端口参数。仅当宿主监听 6666 时，`scripts/workbench/desktop/renderer.cjs` 在本次窗口进程内启用私有回环连接，要求本次登录的会话凭据和匹配的请求来源，目标固定为原工作台。仍由原生宿主做完整权限检查。其他端口继续直连。运行检查改称「Spark Harness 桌面」，原有 webVersion 字段对应「内置界面」。
- S3：语法、定向 lint、类型和生产构建通过，桌面测试 5/5，运行检查 E2E 2/2。隔离默认端口下，Node 24.20 实机 dev 看到首页，可粘贴中文、全选、清空。工作台报告本机存储可读取、中转正常。未认证访问窗口临时连接返回 403；关闭窗口退出 0，6666 和 6667 均释放。Node 24.24 编译启动通过，真实工作台状态 200、SSE 200、WebSocket 101，Ctrl+C 退出 0。动态端口直连仍能启动和退出。
- 用户确认的切换：仅向已核对归属的旧进程 52300 发送 SIGINT。原数据文件和锁路径标识不变。最终从项目执行真实 `npm run dev`，工作台 6666、中转 6667，健康检查 200，4311 已释放。原生窗口可见标题、边栏、输入框和设置，无登录链接；未操作用户会话。见 round027 的 default-final、window-ownership、compiled-6666、observed-stream、dev-verified、transport-r、console-r、live-stop、live-window、interaction-live.txt。
- 限制：未验证其他平台；窗口内部临时来源不保证跨次启动保留按来源隔离的页面临时状态。原数据目录和会话数据库继续共用。
