# Implementation Report

## Summary
以独立工作台接入同版 SDK，没有打包原桌面客户端。账号和好友关系由一个中转维护，模型在每个成员的
本机工作台调用。普通聊天不经过模型；助手请求可手动答复或在授权后自动答复。

## Files Changed
- 中转与团队客户端：`src/relay`、`src/shared`、`src/studio/social.ts`。
- 个人工作台：`src/sdk`、`src/plugins`、`src/studio`、`src/main.ts`。
- 浏览器：`web`。独立中转包：`scripts/package-relay.mjs`、`Dockerfile`。
- 使用说明与示例：两份 README、`docs/api.md`、`docs/credits.md`。

## Important Decisions
见 [Decision 001](../../.ai/decisions/001-boundaries.md)。原生客户端与协议原样导出，工作台单独设置
运行配置，不引入桌面登录或市场。个人工具不暴露给来信。两类插件沿用本地统计核心、个人模板格式化器和
独立授权声明，不修改本机桌面宿主、命令或权限。原有项目 LICENSE 未改。

## Validation
- Risk Level: S3。涉及新的认证、权限、持久化、共享 API 和构建。
- Node.js 24.24.0，独立目录按锁文件执行离线 `npm ci`，安装完成。分阶段执行 `node --test`：
  中转 4、团队编排 3、本机 HTTP 2、个人会话 3、插件 2、SDK 导出 1、运行时 3、图像和工具 1，共 19 项通过（含返工新增 1 项）。
  调整个人技能目录后，相关原生会话、提问恢复和图片工具用例通过。
- SDK 测试使用实际子进程及本机受控 HTTP 模型端点，验证命令、目录切换、事件、图片、工作区读取、
  交互、取消与恢复。审批状态机另测。对照锁定包，运行时 8 个客户端导出和 2 个协议导出均指向同一对象。
- 真实推理：本机 llama.cpp + Qwen2.5-0.5B-Instruct Q4_K_M，`node tests/local-model.ts` 验证两端模型
  各调用一次、原请求与对应回复共两条消息；小模型自行拟题偏题，不据此评价回答质量。
  加 `--direct` 发送“法国的首都是哪座城市”，经同一中转收到“巴黎”，无连锁答复。
- 独立中转：`npm run build:relay`、单独安装、Docker arm64 镜像构建通过。非 root 运行，健康检查、
  无邀请码拒绝、正常注册、容器重启后仍可访问、退出后令牌失效。
- `npm run lint`、`npm run typecheck`、`npm run build` 成功。Vite 提示部分前端依赖的
  `use client` 指令不保留；这里是纯客户端构建。隔离目录 `npm start` 启动中转和工作台，
  两个 `GET /healthz` 都是 200，首页含进程 nonce，实际浏览器入口脚本可取。
- `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e` 两项通过。使用编译产物、两个隔离的工作台、
  一个中转与受控模型：1360×860 和 390×860 用户注册、申请、同意、私信、手动代答、授权、
  个人回复草稿经确认发给对方助手、自动代答、删除；设置保存、SDK 交互式提问和用量展示。
  已查看首页、两种尺寸的好友消息与用量截图。浏览器测试不代替上面的本机真实模型验证。

## Model endpoint rework
首次验收发现只有工作台设置限制模型地址。新实施者在 `src/shared/model-endpoint.ts` 提取统一校验，
由设置与运行时共用，在创建临时目录和发起请求前拒绝非回环 HTTP 及携带凭据、查询或片段的 URL。
保留原生 SDK 导出、HTTPS 模型路径与本机回环 HTTP。定向验证：工厂 6 种拒绝输入、
个人与好友真实 SDK 子进程、工作台密钥绑定共 4 项通过，改动文件 ESLint、项目类型检查、
服务端编译通过。独立使用方仅加载构建产物，导入客户端、协议和团队接口、编译声明并调用
公开工厂；非回环 HTTP 按预期被拒绝，未创建用户目录。未接触外部模型。

## Known Limitations
- 中转可读消息，非端到端加密。按一个可信操作系统用户使用工作台；服务端对外使用 HTTPS 反代。
- 原生 SDK 导出完整不等于每个供应商、每种工具都在图形界面逐项实测。真实付费模型、外网部署和云端 CI 未执行。
- 没有安装原桌面修改器或改变本机其他软件。已适配部分及其许可证见组件说明。

## Remaining Questions
无待实施的技术决策。仅授权本地提交，未授权推送、PR 或发布。
