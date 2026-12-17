# Implementation Report

## A · HTTPS 与环境
- Scope：compose.yaml、Caddyfile、.env.example、忽略和打包白名单、src/main.ts 与 src/shared/environment.ts、tests/environment.test.ts。Caddy 管理证书、IP 无 SNI 回退、反代与 HTTP 跳转；中转只暴露容器内部端口。保留本地模式，按进程筛选环境配置。
- S3：实施 Agent 的 compose config 和 2.11.9 离线 adapt 通过，初版 IPv6 跳转缺方括号已修。协调者在相同配置 a0 实际构建镜像并经临时回环 HTTPS 验证。internal 与 manual 均校验 CA 和 IP 后 200，308 保留请求路径；错误邀请码 403，注册 201，事件流立即返回 refresh，重建后原 CA 和账号可用。已清理临时实例、映射和卷。环境与独立中转测试 4/4。
- Evidence：round024/stages/a.patch，a-config.txt，tls-a0.*，tests-a.*。未向公网申请证书、未测公网续期或 IPv6 实际网络。下一段接入管理认证和发行签名。

## B · 离线发行
- Scope：两个发行命令、scripts/workbench/update.mjs、src/shared/{environment,release}.ts、src/updates/runtime.ts、环境示例及发行专项测试。私钥不进仓库；规范清单、整包上限、清单签名、载荷 SHA-256、解压与路径白名单在两端共用。
- S3：tests-b 首次因测试隔离环境变量未定义而未启动；修正调用后 tests-b2 5/5。cli-b 在临时配置下完成真实生产构建并签出 0.1.1，750424 字节；包内 59 个编译模块与 3 份 Web 资源和产物逐字节一致。无密钥、重复生成及同名输出均未覆盖；本次示例私钥已删除。
- Evidence：round024/stages/b.patch、tests-b2.*、cli-b.*、pack-example.mjs。样品仅用于中转验证，不是正式发布。新的前端构建依赖会改变兼容指纹，端到端阶段需重新生成样品。

## C · 管理面板与分发
- Scope：src/relay、src/main.ts、web/src/admin、构建脚本与 Docker 精确白名单、根清单与锁文件、相关测试。管理页与用户登录独立，React DOM + Radix Alert Dialog 只用于构建。单个中转写入进程，If-Match 绑定所见状态，SQLite 只保留当前包、最近 20 条记录，启动时再验签。撤回不卸载本机版本、不自动恢复旧版。
- S3：npm run typecheck 通过，相关测试 25/25。独立部署包仅安装 zod，真实浏览器登录失败 401、成功 200，预览/确认发布、两次取消确认、刷新与退出清除登录、撤回均通过。桌面和 390px 视口无横向溢出，无外部请求或凭据入浏览器存储。回环 Docker HTTPS 经受信 CA，篡改 422，上传 201，清单 200，重建后下载 750424 字节与原签名文件一致；撤回 200 后清单 204、旧包 404。未连接真实用户或公网服务器。
- Evidence：round024/stages/c.patch、typecheck-c.*、tests-c.*、build-panel.*、ci-panel.*、panel-ui-c0.*、screens/panel-c0、docker-panel-c0.*。c0 到 c 仅更新三个测试文件。另已在本机生成不入 Git 的开发配置 .env（0600），独立随机管理令牌，只保留在用户文件，未预置真实 IP、邀请码或发布公钥。

## D · 启动检查与安装
- Scope：src/updates、src/shared/{team,studio,release}.ts、src/studio 的入口、运行时、配置与路由；Web 设置和工作区更新提示；必要测试。复用 owner 鉴权与事件流。仅向进程传递更新公钥和版本等必要信息，内部 CA 只支持父进程已设的绝对信任路径。不从清单执行安装脚本，不向团队账号开放安装。生产启动器只切换已验签的宿主、好友工具与界面，拿到登录链接再提交版本选择。
- S3：共享验证补充实际宿主和好友入口、TeamClient 与更新共用中转地址校验；shared-d0 26/26，独立中转重新打包。dev-d0 无公钥双服务可用且未替换生产入口。typecheck-d 通过，原生设置浏览器回归 settings-d1 4/4。tests-d 首轮 11/13，lint-d1 报未使用的大小上限；诊断发现读取本地包的 SQLite 双参数查询漏传长度上限，包落盘后会被误判不存在。改在存储层传入上限，并让中断形成的空库可恢复、提交失败不宣称生效。两个失败用例在 tests-d2 通过，涉及两文件的 lint-d2 通过。build-d2 生产编译通过。
- Evidence：round024/stages/d2.patch、diagnose-store-d.mjs、上述检查和日志。旧 d1 样品只验证发行，不用于安装；组合验收使用修正后独立签署的样品。

## E · 真实工作台与 Docker HTTPS 组合
- Scope：双语部署说明、技术栈、Decision 026、交接与测试证据。采用隔离的 Docker Compose 项目，仅监听回环，用 Caddy 测试 CA 正常验证 IP HTTPS；测试副本增加临时访问计数，不在项目开启访问日志。
- S3：issue-d2 从源码临时副本生成 0.2.0 签名包，64 个 JS 模块及 3 份资源，764401 字节。只在该副本加入两个字符串标记，用于区分实际运行的宿主代码和界面。delivery-e2 通过管理接口发布；正式版 npm start 在打开浏览器前即查询一次清单，第二标签页无额外检查。未明确确认的安装请求被拒绝，用户确认前零整包请求。点击确认后下载并校验，仍运行 0.1.0；以 npm run studio 重启，宿主和前端两个标记都变为 signed-0.2.0。确认退回后再次 npm start，标记都消失，运行 0.1.0，原工作区文件保留，无额外下载。手动检查、再次确认、撤销待安装、管理员撤回通过。临时服务、卷、证书、签名私钥已清理，未推送或上线。
- Evidence：round024/issue-d2.*、delivery-e2.*、screens/delivery-e2、upgrade-test-app.mjs、pack-example.mjs、compose-delivery.py、update-direct.mjs 和 update-https.mjs。docs-check 验证双语命令、内部链接、模板与锁文件增量。公网的 CA 签发、续期和 IPv6 仍仅限配置检查。

## D1 · 共存提示返工
- S1，只有 web/src/settings/WorkbenchUpdates.tsx 的 noticeTitle 两行行为变更。pending 仍优先，检查有新版时在启动结果后附上新版本；现有整条标题匹配确保此前点「稍后」不会抑制不同版本。没有改变状态、下载或安装接口。
- 单项定向检查 notice-d3：将实际提示组件与最小宿主替身装入本机 React 浏览器页面。启动结果和发现新版可同时显示，稍后隐藏同一消息但放行后续不同版本，待重启优先。publish-web-d3 仅刷新本地 Web 产物，无须重做已通过的组合部署。

## F · 版本更新入口
- S1：UpdateNotice 在侧栏与折叠后的输入区复用原生下载图标和按钮。移除卡片、版本号和「稍后」「查看更新」操作。可用新版只显示「有新版本」，待重启和启动结果另用状态文字。plugin.tsx 导航和设置页标题为「版本更新」，双语说明同步。
- round025：publish-web 仅刷新工作台 Web 扩展。Chromium 在本地签名 0.2.0 清单下实测新旧入口（notice.mjs、baseline/modified.stdout、screens）。新版为图标在左的单行，点击后导航和标题均为「版本更新」，目标版本保留在详情。「下载并安装」弹出确认，确认前安装及整包请求均为零。折叠逻辑按差异审阅，未另跑安装或部署测试。

## G · 中转 6667
- 入口、Docker 监听与健康检查、Caddy 上游、独立包白名单和用法同步。Node 24 的 Fetch 对 6667 返回 bad port；本机 HTTP 6667 由 Node HTTP 接口承载，其他地址仍按原 Fetch 和 HTTPS 约束处理。账号、通知、运行检查、更新共用流式请求，禁止重定向，不改浏览器或全局策略。
- S3，round027 的 stages/g0.patch。初次回环监听和 Docker 接口因沙箱不可用，获准后在临时目录验证。baseline-local / modified 同一命令从 [::1]:4311 改为 [::1]:6667，健康检查与注册、快照、退出成功。transport-type、tests-g0 39/39 通过。local-flow 的独立工作台（临时使用 16666）实测中转 6667 健康、好友邀请和接受、SSE、重复待答请求、签名清单从空到 0.2.0 可用，未下载。
- docker-g0 在回环上使用隔离 Compose、临时证书与测试数据。容器内部 6667 健康、无直接映射，Caddy HTTPS 健康、管理页面和授权接口 200，未授权 401；测试实例与卷已清理。未接触用户的运行实例或生产环境。
