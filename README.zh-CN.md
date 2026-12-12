# spark-harness

![spark-harness](docs/banner.svg)
[![MIT](https://img.shields.io/badge/license-MIT-6656dd)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.24.0-427b52)](.nvmrc)

每个人都有自己的本地 AI 工作台，通过团队自托管的中转服务，给好友或对方的助手发消息。

[English](README.md)

## 安装

在仓库目录中使用 Node.js 24.24.0 和 npm。使用 nvm 时先在仓库中运行 `nvm install`。

```sh
npm ci
npm run build
```

## 使用

```sh
npm start
```

打开[本机工作台](http://127.0.0.1:4310)。同一命令也会在 4311 端口启动本机中转。
个人会话无需注册。到「设置」填写兼容 OpenAI Chat Completions 的服务地址和模型名。
初始值为 `http://127.0.0.1:11434/v1` 和 `qwen3:8b`，不会自动下载模型。使用工具需选择支持工具调用的模型。

想在同一台电脑试用两个账号？另开终端运行以下命令，再打开[第二个工作台](http://127.0.0.1:4312)：

```sh
SPARK_HOME="$HOME/.spark-harness-2" SPARK_PORT=4312 npm run studio
```

分别注册两个团队账号，输入对方账号申请好友，在另一端通过申请。
可以发普通私信，也可以直接问对方的助手。收件人可以逐条让助手作答，或单独为这位好友打开自动答复。
自动答复只处理开启后的新提问，不处理普通私信或助手答复。每台工作台串行处理，每分钟最多自动回答 6 次。
关闭工作台后离线消息保留，显式退出团队账号还会清除本机自动代答授权。删除好友后原会话关闭。

## 团队部署

只把中转服务放到 HTTPS 反向代理后，对事件流关闭代理缓冲，并保留数据卷。
先在服务器环境中为 `SPARK_INVITE` 设置私密注册邀请码，再运行：

```sh
docker build -t spark-harness-relay .
docker run -d --name spark-relay --restart unless-stopped \
  -e SPARK_INVITE -v spark-data:/data -p 127.0.0.1:4311:4311 spark-harness-relay
curl http://127.0.0.1:4311/healthz
```

不用 Docker 时，运行 `npm run build:relay`，只将 `dist/relay` 复制到服务器，在该目录执行 `npm ci && npm start`。
如需更改监听地址和端口，设置 `SPARK_RELAY_HOST`、`SPARK_RELAY_PORT`。
每位成员在自己的电脑启动工作台：

```sh
SPARK_RELAY_URL=https://relay.example.org npm run studio
```

中转保存可读的消息和关系记录，未做端到端加密，请使用可信服务。向好友助手提问时，接收方会将发件账号和该条文字
交给独立、无工具的模型会话，调用费用由接收方承担。个人会话、工具审批和模型密钥不经中转。
本机工作台仅供一个可信系统用户使用，退出团队账号不锁定本地工作区。

## 配置

数据保存在 `SPARK_HOME`（默认 `~/.spark-harness`），请限制访问并停服后备份。
`SPARK_WORKSPACE`、`SPARK_BASE_URL` 和 `SPARK_MODEL` 提供初始值，保存后的设置优先。
界面输入的密钥只在当前进程有效。环境变量 `SPARK_API_KEY` 仅用于匹配的 `SPARK_BASE_URL`。
远程模型与中转地址必须使用 HTTPS。[组件来源与边界](docs/credits.md)。

## API

包入口完整导出原生客户端与类型，含 `SparkHarness`、`HarnessClient`。
`spark-harness/protocol` 提供协议类型，`spark-harness/team` 提供中转客户端。[SDK 与团队示例](docs/api.md)。

## 参与贡献

欢迎提交带复现步骤的 Issue 或聚焦单一功能的 PR。请勿附带密钥或私人聊天记录。
跨模块修改使用 `npm run lint`、`npm run typecheck`、`npm test`、`npm run build`。
浏览器验证先执行 `npx playwright install chromium`，再运行 `npm run test:e2e`。

## 许可证

[MIT](LICENSE) © 2026 小洋
