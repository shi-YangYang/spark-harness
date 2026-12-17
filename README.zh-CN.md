# spark-harness

![spark-harness](docs/banner.svg)

[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.24.0-427b52)](.nvmrc)

Spark Harness 是一款本地 AI 工作台。通过团队自托管的中转服务，你还可以和好友的 Agent 对话。

[English](README.md)

[安装](#安装) · [使用](#使用) · [配置](#配置) · [团队部署](#团队部署) · [构建与发布](#构建与发布) · [API](#api) · [参与贡献](#参与贡献) · [许可证](#许可证)

## 安装

### 本地体验：从源码启动

准备好 [Node.js 24.24.0](.nvmrc) 和 npm，在仓库根目录运行：

```sh
npm ci
npm run dev
```

桌面会直接打开个人工作区，不需要团队账号。首次启动可能下载 Electron。开发数据默认放在 `~/.spark-harness/development/`，与正式版分开。

想试用「团队/好友」？开发版自带的本机中转默认创建测试账号 `111`，密码 `111`。连接外部中转时不会创建这个账号，编译版、安装版和独立中转也不会。

### 加入团队：使用安装包

1. 向管理员获取安装包、中转地址和登录方式。Apple 芯片 Mac 打开 `.dmg`，将 Spark Harness 拖入「应用程序」；Windows x64 运行 `.exe`。无需另装 Node.js 或 DSH。
2. 在 macOS 的 `~/.spark-harness/.env` 或 Windows 的 `%USERPROFILE%\.spark-harness\.env` 中写入团队地址。目录不存在时先创建。把示例域名换成管理员提供的域名或公网 IP，不带协议、端口或路径：

   ```dotenv
   SPARK_PUBLIC_HOST=relay.example.com
   ```

3. 打开应用，用管理员创建的账号登录，或在团队已启用钉钉时选择「钉钉一键登录」。安装版和编译版都需要登录，启动时会向中转验证已保存的会话。

## 使用

### 配置模型，开始第一次对话

打开 **设置 → API**，选择 OpenCode Go、DeepSeek 官方 API，或添加自定义 OpenAI 兼容接口。使用自定义接口时，填写可信的基础地址（如 `https://api.example.com/v1`）、模型 ID 和所需密钥，不要附加 `/chat/completions`。

点「保存并设为默认」。新会话和之后收到的好友任务会使用该模型。已有会话可单独切换。工作台在本机运行，但你输入的内容和任务所需的上下文会发给选定的模型服务。

打开一个你信任且包含 README 的项目，新建会话试着问：

```text
读一下 README，告诉我这个项目解决什么问题、如何启动。不要修改文件。
```

「设置 → 运行检查」可查看本机存储、中转连接、登录状态和模型配置，不会实际调用模型。「Token 用量」分别统计个人会话与好友任务。

### 请好友的 Agent 帮忙

假设你想让 `@bob` 的 Agent 查阅他工作区里的会议纪要。**你联系的是他的 Agent，不是给他本人发私信。**

1. 在「团队/好友」搜索完整账号 `@bob`，发送好友申请。钉钉用户也可以在「团队」查找已登录过同一中转的同企业成员。
2. Bob 同意后，需要在**他的工作台**选中你，打开「聊天设置 → 允许对方完全访问我的 Agent」。你这边的开关只控制他能否使用你的 Agent。
3. 点 Bob 的名字，在「Agent 聊天」里问「周五的会议有哪些议题？」再追问「第二项需要准备什么？」回复会出现在同一对话里。

也可以新建个人会话，切换到「好友模式」，点「选择好友 Agent」，让自己的 Agent 整理答案，例如：「@bob 请向对方的 Agent 了解周五的议程，帮我列一份准备清单。」如果结果还没到，稍后点「查看 Agent 聊天」，不必重复交办。

### 授权前请留意

- **完全访问默认关闭，按好友单向授权。** 授权后，好友交办的任务无需你逐条批准。任务会使用你的模型和工具，能按本机策略读写你的工作区，模型费用也由你承担。
- 处理好友任务时，你的工作台需要在线。关闭主窗口会中断本机任务。在「我的账号 → 管理 Agent 访问」查看授权，进入相应好友的「聊天设置」即可撤销。撤销授权不能撤回已经执行的操作，也不能退还已产生的费用。
- 中转保存发给好友 Agent 的消息和最终文字回复，**不提供端到端加密**。个人会话、工具记录和模型密钥不会自动同步到中转，但回复可能包含工作区里的资料。

个人会话和好友任务共用项目内置的 DSH `0.3.0-rc.2`，包含 [dsh-unregulated](vendor/dsh-unregulated) `1.4.1` 的运行时组件。它默认加载随包提示词，在模型拒答时可能自动重试，也会改变默认审批和沙箱行为。终端命令和插件仍可能使用当前系统账号的权限，只向可信好友授权。

## 配置

源码和编译版默认读取项目根目录的 `.env`，安装版默认读取用户目录下的 `~/.spark-harness/.env`。进程环境变量优先，修改后重启。按需从 [配置模板](.env.example) 选取参数，**不要把服务器的整份配置发给成员**。

| 参数 | 用途 |
| --- | --- |
| `SPARK_RELAY_URL` | 完整 HTTPS 中转地址，可含反向代理路径。优先于 `SPARK_PUBLIC_HOST` 和 `SPARK_HTTPS_PORT`。设置远程地址后不再启动随桌面运行的本机中转。 |
| `SPARK_HOME` | 数据根目录，默认 `~/.spark-harness`。使用应用目录外的绝对路径。备份可能包含凭据，请妥善保管。 |
| `SPARK_WORKSPACE` | 初始工作区，填写应用目录外已存在的绝对路径。 |
| `SPARK_BASE_URL`、`SPARK_MODEL`、`SPARK_API_KEY` | 自定义模型服务的基础地址、模型 ID 和密钥。 |
| `SPARK_PORT`、`SPARK_RELAY_PORT` | 本机工作台和中转端口，默认分别为 `6666`、`6667`。 |

如果本机 DSH 桌面版已使用 OpenCode Go，Spark 可只读复用其模型和密钥。也可在启动进程的环境中设置 `OPENCODE_GO_API_KEY`，不要将密钥提交到仓库。

## 团队部署

只需为团队部署一份中转，Agent 仍在各成员的电脑上运行。以下命令在装有 Docker Compose 的服务器上、仓库根目录中执行。

1. 首次部署时复制配置模板，已有 `.env` 则直接编辑。生成一个随机管理令牌：

   ```sh
   cp -n .env.example .env
   chmod 600 .env
   openssl rand -hex 32
   ```

2. 在服务器 `.env` 设置 `SPARK_PUBLIC_HOST` 和 `SPARK_ADMIN_TOKEN`，后者填入上一步生成的值，**仅留在服务器**。向公网开放 Caddy 使用的 TCP 80、443，不要直接暴露中转端口 `6667`。

   ```sh
   docker compose up -d --build
   docker compose ps
   ```

3. Caddy 签发证书后，访问 `https://relay.example.com/healthz`，应返回 `{"ok":true}`。用真实地址替换示例域名。在同一站点的 `/admin/` 用管理令牌登录，创建成员账号。团队不开放自助注册。

<details>
<summary>钉钉登录、备份与独立中转</summary>

- **钉钉登录**：另用 `openssl rand -hex 32` 生成 `SPARK_DINGTALK_KEY`，写入服务器配置并重新运行 Compose。在「登录管理」填写 Client ID、Client Secret、CorpId，向钉钉应用登记面板显示的完整回调地址。单独备份加密密钥。
- **升级与备份**：先升级中转，再升级桌面。停服后备份 `relay-data` 数据卷中的数据库及相邻的 `relay.sqlite.desktop/`，保留 `certs/`。不要用 `docker compose down -v` 清理生产环境。
- **不用 Docker**：运行 `npm run build:relay`，只把 `dist/relay/` 复制到服务器，在该目录运行 `npm ci && npm start`。把 `SPARK_HOME` 放在发布目录之外，用 HTTPS 反向代理并关闭事件流缓冲。

</details>

## 构建与发布

在仓库根目录运行 `npm ci` 后，按需选择：

| 命令 | 用途 |
| --- | --- |
| `npm run build` → `npm start` | 编译工作台和 SDK 到 `dist/`，再打开编译版。 |
| `npm run studio` / `npm run relay` | 编译后只启动桌面 / 只启动中转。 |
| `npm run dist` | 直接为当前平台构建完整安装包和 SHA-256 校验文件，输出到 `dist/installers/`。 |
| `npm run dist:mac` / `npm run dist:win` | 在 Apple 芯片 Mac 上构建 DMG；在 Mac 或 Windows 上构建 x64 EXE，后者需 `tar` 和 NSIS 3 的 `makensis`。 |

**GitHub 草稿**：进入 **Actions → [Draft Release](.github/workflows/release.yml) → Run workflow**，选择 `main`。流程锁定触发时的提交，用项目完整打包命令构建 DMG 和 EXE，连同两个校验文件创建草稿。版本来自 `package.json`，标签为 `vX.Y.Z`；同名标签或 Release 已存在时停止。不会自动公开或部署。

安装包包含 Electron、Node.js、工作台、项目内置的完整 DSH（含 `dsh-unregulated`）和运行依赖。macOS 仅临时签名、未公证；Windows 未签名。

<details>
<summary>向团队推送签名更新（与 GitHub 草稿分开）</summary>

首次在发行机运行 `npm run update:keys`，将 `SPARK_UPDATE_PUBLIC_KEY` 配置到中转和各工作台并重启。私钥留在发行机，妥善备份，不要上传。

提高项目版本号，准备最终安装包及对应的 `.sha256` 文件后，分别签出所需平台的更新包：

```sh
npm run update:desktop -- --target darwin-arm64 --notes "升级桌面运行环境"
npm run update:desktop -- --target win32-x64 --notes "升级桌面运行环境"
```

在后台「版本管理」上传 `dist/releases/` 中的 `.spark` 文件，核对平台和版本后手动发布。成员在「设置 → 版本更新」确认安装。只更新兼容的工作台内容时可指定更高版本，例如 `npm run update:pack -- --version 0.2.0 --notes "优化启动"`；更换内核需要整应用更新。

</details>

## API

构建后可使用 `openSparkHarness`、`SparkHarness` 和 `HarnessClient`。参见 [SDK 与团队示例](docs/api.md)，包括 `spark-harness/protocol` 和 `spark-harness/team`。

## 参与贡献

欢迎在 [Issues](https://github.com/shi-YangYang/spark-harness/issues) 提问或报告问题，也欢迎提交聚焦单一改动的 PR。请附复现步骤，不要上传密钥或私人对话。

[Verify](.github/workflows/ci.yml) 只在 PR 合并后检查合并提交。修改 GitHub 工作流，或修改 `src/`、`web/src/`、`scripts/` 中的代码或样式时，请在同一 PR 同步更新对应的 `tests/*.test.ts` 或 `tests/e2e/**/*.spec.ts`。纯文档修改不要求更新测试。

本地检查：`npm run lint`、`npm run typecheck`、`npm run build`、`npm test`。浏览器测试先用 `npx playwright install chromium` 安装 Chromium，再运行 `npm run test:e2e`。

## 许可证

[MIT](LICENSE) © 2026 小洋
