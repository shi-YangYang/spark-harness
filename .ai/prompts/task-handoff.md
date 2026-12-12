# Spec 002 交接

## Role / Goal
独立验收 Spec 002：按用户纠正，直接运行官方开源 Web UI，不再使用自行开发的工作台。项目已存在，分支 dev。
用户授权按功能本地提交；协调者负责 Git，禁止推送、安装到用户真实配置或修改已安装桌面应用。
## Context
见 Spec 002、Plan、Decision 002、Decision 001 的原生 SDK 和中转权限边界。已在空白临时目录用
锁定版本 Web Profile 成功验证官方主界面、模型设置和本机 Token 插件。旧工作台在 dfa5972。
## Scope
- 宿主实施：src/main.ts、src/studio、必要的 src/shared、src/sdk、相应 Node 测试。协调者负责 npm 清单、
  依赖、插件构建、品牌素材、浏览器测试、文档和集成。Client 实施者负责 web/src。
- 使用 npm 包 @deepseek-ai/dsh 运行 --profile web --patch <独立补丁> --host 127.0.0.1 --port <端口> --no-open。
  终端输出品牌和本机登录链接，不向中转/日志外发。webserver.tapIndex 变换标题与图标，不修改前端资源。
  用 name 为本包 Host 插件绝对路径的 insert 挂载 Client（根清单导出 ./client）以及本机仪表盘。
- 使用 ctx.webServer.register 的 auth: required、owner 和同源防护。GET /spark/events 只发 refresh，POST /spark/<方法>，
  application/json + X-Spark-Client: 1。沿用已有团队类型、鉴权和 JSON 错误格式，state 返回 {team,model,...}，
  不再从浏览器调用自建个人接口。模型与团队凭据不出现在状态中。服务本机启动和退出应可控。
- 个人助手、默认设置、文件和审批由官方宿主提供。团队模型单独受 SPARK_* 控制，经无工具 SDK 代答，
  不复用个人历史。用户在官方设置添加的其他模型不应自动变成好友模型。安全提示模板仅用于个人。
- Client 实施：删除自建 SPA，只开发原生插槽组件。使用 spark-harness 插件名、官方组件和 React 宿主实例。
  原生品牌槽、好友入口、通讯录、好友对话、自动回复授权、分享需本人确认。响应式且不另建独立应用。
## Commands
Node.js 24.24.0。分阶段做必要检查，S3；不要重复已通过且不受影响的检查。禁止调用真实付费模型。
实施批次已在 dev 本地提交，见 specs/spec-002-native-ui/implementation.md。验收者只读核对相关 diff、
测试和证据，不修改实现。返回 PASS / FAIL 和依据。未授权推送、合并或发布。
