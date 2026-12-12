# 工作台交接

项目为 NEW；分支 dev。用户授权技术决策与按功能本地提交，协调者负责 Git，不推送。
已完成中转、SDK 运行配置、插件适配、本机服务与中文 Web 的实施和集成测试。独立验收请参考
specs/spec-001-team/ 的 Spec、Plan、实施报告、Decision 001、两份专项规则和相对 89a1ab4 的变更。
以 src/shared/studio.ts 为工作台契约。检查权限、工作台行为及交付边界，不重复已明确通过的测试。
不读桌面用户配置、不访问真实账号或付费接口。测试用临时目录、临时端口和 tests/provider.ts。
采用 node 24.24.0、npm 锁文件；构建、验证命令见 constitution/tech-stack.md。

## 接口

- src/studio/index.ts 导出 createStudio({home,relay,webRoot,env?}) 返回未 listen 的 HTTP server 和
  异步 close()，即 {server,close}；close 关闭活动 SSE、SDK 和数据库。环境变量见下方。
- 本机只监听 127.0.0.1，严格 Host 与 Origin，拒绝跨站请求、任意路径读取和框架嵌入；
  界面 GET / 载入 webRoot 下的 index.html，把其中的 __SPARK_NONCE__ 替换为随机进程密钥。
  前端从 meta[name=spark-nonce] 取值，POST /api/<方法> 用 application/json、X-Spark-Nonce；
  成功直接返回 DTO，失败以适当 HTTP 状态返回 {code,message}。GET /api/events 仅发 data: refresh；
  客户端据此读取 state，以及当前页消息。GET /healthz 只返回 {ok:true}。不启用 CORS。
- 本地仅一个可信 OS 用户；个人工作区与团队登录独立。默认在 SPARK_HOME/workspace，
  SPA 不需要注册即可使用个人助手。团队连接状态不阻塞个人使用。登录状态、模型设置、历史存储于本机。
- src/main.ts：npm start 默认工作台和中转；npm run relay 或 npm run studio 单独运行。
  SPARK_HOME 默认 ~/.spark-harness；SPARK_PORT 工作台 4310、SPARK_RELAY_PORT 中转 4311；
  SPARK_RELAY_URL 用于连接独立中转，SPARK_RELAY_HOST 默认回环，非回环需 SPARK_INVITE。
  SPARK_BASE_URL、SPARK_MODEL、SPARK_API_KEY、SPARK_WORKSPACE 可作默认配置。
  不允许将旧密钥自动转发至不同模型地址。非回环模型/中转必须 HTTPS。仅本机验证，不上线。
- src/studio/social.ts 的 Social 负责团队操作、重连与授权。auto 为 friendshipId[]，
  pending/answering 为消息 id，failures 为可重试失败；只把好友 ask 的文字送到独立的 peer 进程。
- src/sdk/runtime.ts 的 openRuntime 返回 {harness,close}；个人启用原生问题与审批回调。
  运行通知连接 UsageLedger.observe；以 SDK 最终结果为准。审批默认拒绝；只发最终代答、不转发工具事件。
  run、answer 先受理，状态与最终结果经 SSE 和查询入口交付。退出、撤权和停止应中止相关进程。
- 界面简体中文，沿用本地 beUI 组件风格。产品标识 spark-harness，不显示厂商账户登录或市场。
  保留插件作者和组件库授权说明。页面包含个人会话、通讯录、好友消息与助手请求、用量和设置。
