# spark-harness

![spark-harness](docs/banner.svg)
[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.24.0-427b52)](.nvmrc)

每个人都有自己的本地 AI 工作台，通过团队自托管的中转服务，给好友或对方的助手发消息。

[English](README.md)

[安装](#安装) · [使用](#使用) · [团队部署](#团队部署) · [配置](#配置) · [API](#api) · [参与贡献](#参与贡献) · [许可证](#许可证)

## 安装

在仓库目录中使用 Node.js 24.24.0 和 npm。使用 nvm 时先在仓库中运行 `nvm install`。

```sh
npm ci
npm run build
```

仅改工作台界面可运行 `npm run build:web`。不要同时运行多个构建。遇到“构建目录已占用”时，先确认没有在运行的构建，再检查并移走 `dist/.workbench-stage`，保留其中的旧产物后重试。

## 使用

```sh
npm start
```

打开终端打印的**本机登录链接**。它用于进入本机工作台（默认端口 4310），不是厂商账号登录。
链接包含凭据，不要分享。这个命令还会在 4311 端口启动本机中转。

工作台直接运行[原版开源 Web 界面](https://github.com/deepseek-ai/deepseek-harness)，个人会话无需注册团队账号。
默认使用 [OpenCode Go](https://opencode.ai/docs/console/go/)，不需要本地模型。若本机 DSH 桌面版已选择 Go，Spark 启动时只读使用该模型及对应的 Go 密钥，不修改 DSH。
没有桌面配置时，默认模型为 `deepseek-v4.1-flash`，可用 `OPENCODE_GO_API_KEY` 提供自己的 Go 密钥。不要把密钥写进仓库或发给好友。
使用工具需模型支持工具调用。自动生成会话标题可能额外调用一次模型。

构建已将 dsh-unregulated 1.2.0 适配写入 Spark 自带内核，本人会话、SDK 和获授权的好友来信默认使用，无需启用页面或开关。
内核包含原提示和审批/沙箱默认行为；仅运行可信工作区。首次构建约需额外 1.6 GB，原依赖与本机 DSH 不修改；各人的数据与配置独立。

### 选择模型

打开 **设置 → API**，选择一个来源。默认模型尚未配置时，也可以直接点侧栏的「配置 API」。

- **订阅 → OpenCode Go**：已显示“本机 DSH”时无需粘贴密钥。也可以为 Spark 单独填写 Go 密钥。
- **订阅 → DeepSeek 官方 API**：使用自己的 DeepSeek API 密钥，选择 [DeepSeek 官方模型](https://api-docs.deepseek.com/)，如 `deepseek-flash` 或 `deepseek-v4-pro`。Go 的密钥不能在这里用。
- **自定义 API**：填 OpenAI 兼容服务地址（如 `https://example.com/v1`）、模型 ID 和密钥。不同地址分开保存；改用新地址需要另填密钥。

点击「保存并设为默认」后，新的个人会话和之后的好友代答使用同一模型。已有会话沿用原先的选择。原生高级设置保留在「设置 → 模型」。

### 工作台

- **设置 → 通用设置**：星火主题支持浅色、深色和跟随系统。
- **设置 → 运行检查**：检查本机存储、中转连接、团队登录和默认模型是否已配置。不会调用模型，也不代表模型可用。
- **设置 → 个人偏好**：为内置预设设置个人提示，仅发送给所选模型，不发给好友或中转。切换设置页会保留草稿，点「保存」后才生效。刷新或关闭页面前请保存。自定义完整提示仍用原模板。
- **Token 用量**：按时间、模型或会话查看个人聊天和好友代答的用量、费用估算。CSV 请求明细不含消息正文。

### 好友

同一数据目录只能运行一份工作台，需要多个窗口时，在已登录的浏览器中新开标签页即可。
要在一台电脑上使用两个账号，需同时换数据目录和端口。另开终端运行以下命令，用另一个浏览器配置文件打开新打印的链接：

```sh
SPARK_HOME="$HOME/.spark-harness-2" SPARK_PORT=4312 npm run studio
```

在侧栏「好友」分别注册团队账号，输入对方账号申请好友，在另一端通过申请。
选择「私信」或「问助手」。也可在个人助手答复下点击「发给好友助手」，选人、核对草稿后再发送。
收件人可以逐条让助手作答，或在「聊天设置」中单独为这位好友开启自动答复。
未读消息跨页时可「加载更早未读」或「全部标为已读」。若提示已读状态未同步，点「重试已读」即可，不会发送消息或答复提问。
点「待答」可逐条查看，点「让助手答复」可单独作答。点答复旁的「查看原提问」可读完整原文。
生成时点「停止答复」，这条提问会留在待答中，不影响后续自动答复。已发起的调用仍可能计费，开始发送后不能撤回。
「重新发送」只投递已生成的答复，不再调用模型。退出团队账号或重启工作台后不保留重发缓存。「重试答复」会再次调用模型。
自动答复只处理开启后的新提问，不处理普通私信或助手答复。每台工作台串行处理，每分钟最多自动回答 6 次。
关闭浏览器不等于停止代答。停止工作台进程后离线消息保留；退出团队账号会清除本机自动代答授权。删除好友后原会话关闭。

## 团队部署

只把中转服务放到 HTTPS 反向代理后，对事件流关闭代理缓冲，并保留数据卷。
已有团队请先更新中转，再更新各自的工作台，以免旧中转无法识别会话的好友关系 ID。
先在服务器环境中为 `SPARK_INVITE` 设置私密注册邀请码，再运行：

```sh
docker build -t spark-harness-relay .
docker run -d --name spark-relay --restart unless-stopped \
  -e SPARK_INVITE -v spark-data:/data -p 127.0.0.1:4311:4311 spark-harness-relay
curl http://127.0.0.1:4311/healthz
```

不用 Docker 时，运行 `npm run build:relay`，**只复制 `dist/relay`** 到服务器，在该目录执行 `npm ci && npm start`。
将数据目录 `SPARK_HOME` 设在发布包之外。重新打包时，若旧包内容不同，脚本会保留旧目录并打印路径，不要把备份一起上传。
如需更改监听地址和端口，设置 `SPARK_RELAY_HOST`、`SPARK_RELAY_PORT`。
每位成员在自己的电脑启动工作台：

```sh
SPARK_RELAY_URL=https://relay.example.org npm run studio
```

中转保存可读的消息和关系记录，未做端到端加密，请使用可信服务。向好友助手提问时，接收方会将发件账号和该条文字
交给自己正在运行的 Harness。本人和好友来信共用同一个 Spark 内核、当前模型、预设、工具和个人偏好。
每条来信使用独立的原生会话，不自动带入本人其他私聊历史；需逐条授权或开启该好友自动答复，费用由接收方承担。
中转只传消息和答复，不传私人配置、工具审批或模型密钥。
本机工作台仅供一个可信系统用户使用，退出团队账号不锁定本地工作区。

## 配置

- `SPARK_HOME` 默认是 `~/.spark-harness`。原生会话在 `native/`，个人设置、团队登录、授权和代答用量在
  `studio.sqlite`，本机中转数据在 `relay.sqlite`。旧版 `unregulated/` 目录保留，但不再使用或自动清理。停服后备份整个目录。不会自动导入旧版自建界面的个人记录。
- `SPARK_WORKSPACE` 指定首次打开的工作区，须为已有目录的绝对路径；默认使用数据目录下的 `workspace/`。
- 自定义 OpenAI 兼容接口请同时设置 `SPARK_BASE_URL` 与 `SPARK_MODEL`，需要认证时另设 `SPARK_API_KEY`。
  填服务根地址，不带 `/chat/completions`。自定义地址不会继承 DSH 的 Go 密钥。修改环境变量后重启工作台。
- Spark 手填的模型密钥保存在本机 `native/` 的凭据库。备份含敏感数据，不要上传或共享。自定义 API 地址与模型列表保存在 `studio.sqlite`。
  同一系统用户下的不同工作台默认读取同一份桌面 Go 配置；需要分开时，为每个进程单独指定密钥或自定义接口。
- 远程中转、模型推理及探测模型列表都应使用可信 HTTPS 地址。
- `SPARK_PERSONA` 设置初始个人提示。「恢复默认」优先恢复这个值，未设置时恢复内置默认值。[组件说明](docs/credits.md)。

## API

包入口完整导出原生客户端与类型，含 `SparkHarness`、`HarnessClient`。
`spark-harness/protocol` 提供协议类型，`spark-harness/team` 提供中转客户端。[SDK 与团队示例](docs/api.md)。

## 参与贡献

欢迎提交带复现步骤的 Issue 或聚焦单一功能的 PR。请勿附带密钥或私人聊天记录。
跨模块修改依次使用 `npm run lint`、`npm run typecheck`、`npm run build`、`npm test`。
浏览器验证先执行 `npx playwright install chromium`，再运行 `npm run test:e2e`。

## 许可证

[MIT](LICENSE) © 2026 小洋
