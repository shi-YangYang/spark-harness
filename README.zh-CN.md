# spark-harness

![spark-harness](docs/banner.svg)

[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)

Spark Harness 是一款桌面 AI 助手，能帮你读电脑上的文件、整理项目资料，也能让你在同事授权后直接向对方的 AI 提问。

[English](README.md)

比如，准备周会时，你可以让自己的 AI 从项目笔记里整理本周进展，再问同事的 AI：「上次会上定的交付日期是哪天？」

## 安装

向团队管理员领取安装包和登录账号。**团队安装包已设好服务器地址**，不用填写配置文件或另装运行环境。

| 你的电脑 | 安装方法 |
| --- | --- |
| Mac（Apple 芯片） | 打开 `.dmg`，把 Spark Harness 拖到「应用程序」 |
| Windows（x64） | 双击 `.exe`，按提示安装 |

打开 Spark Harness，用团队账号登录。如果团队已启用钉钉，也可以点「钉钉一键登录」。

<details>
<summary>需要换服务器，或以前手动配过地址？</summary>

手动设置的地址优先。要改用其他服务器，在 Mac 的 `~/.spark-harness/.env` 或 Windows 的 `%USERPROFILE%\.spark-harness\.env` 中设置以下一行，把示例网址换成管理员提供的地址：

```dotenv
SPARK_RELAY_URL=https://relay.example.com
```

要恢复安装包的默认地址，移除自己设置的 `SPARK_RELAY_URL` 和 `SPARK_PUBLIC_HOST`。修改后退出应用再重新打开。

</details>

<details>
<summary>没有团队账号？从源码试用个人工作区，无需登录</summary>

安装 [Node.js](https://nodejs.org/zh-cn/download)（选择 24.24.0，含 npm），然后[下载源码 ZIP](https://github.com/shi-YangYang/spark-harness/archive/refs/heads/main.zip) 并解压。在含有 `package.json` 的文件夹里打开终端，依次运行：

```sh
npm ci
npm run dev
```

个人工作区会自动打开，不用填写团队服务器地址。

</details>

## 使用

### 整理一份周会提纲

1. 打开「设置 → API」，选择 DeepSeek、OpenCode Go 或兼容 OpenAI 的服务。按提示填写模型和密钥，点「保存并设为默认」。
2. 打开存放项目笔记的文件夹，新建会话，试试这样问：

```text
请根据本周的项目笔记整理一份周会提纲：
哪些事已经完成？还有哪些问题？下周要做什么？
每项标出来源文件，不要修改原文。
```

你选择的模型服务会收到问题和任务所需的资料。AI 可以读写文件、运行命令，请只打开你信任的项目。

### 向同事的 AI 提问

1. 在「团队/好友」搜索同事的完整账号（如 `@bob`），加为好友。
2. 请**对方**在「聊天设置」里为你开启「允许对方完全访问我的 Agent」，并保持应用在线。
3. 点击同事的名字，在「Agent 聊天」里提问。回答你的是对方的 AI，不是同事本人。

**只向信任的人授权。** 完全访问默认关闭。你开启后，对方就能让你的 AI 读写工作区文件，无需你逐次确认，模型费用也由你承担。团队服务器会保存发给好友 AI 的问题和回复，不提供端到端加密。

<details>
<summary>团队管理员：如何发布新版？</summary>

1. 更新项目版本号并合入 `main`。打开 GitHub **Actions → Draft Release**，选择 `main`，运行一次。
2. 从同一份 Release 草稿下载 **一个 `.spark` 更新包**。在中转站「版本管理 → 在线更新」选择它，核对版本后确认发布。
3. 老用户可以在应用里检查更新。新用户用「新版本安装包」里的 Mac 或 Windows 下载链接，不必再上传安装包。GitHub 草稿不会自动公开。

首次使用请先升级中转站。在 GitHub 为 `main` 配置受保护的 `spark-release` 环境，把发行私钥（Ed25519 PKCS#8 PEM）保存为环境 Secret `SPARK_UPDATE_PRIVATE_KEY`。仓库变量 `SPARK_INSTALLER_RELAY_URL` 填团队 HTTPS 地址。首次运行后，把 Actions 运行摘要里的 `SPARK_UPDATE_PUBLIC_KEY` 配到中转站。中转站只需要公钥。已有用户应沿用原签名密钥；未配置过公钥的旧客户端需先安装一次新版。

</details>

## 参与贡献

使用中遇到问题？欢迎在 [Issues](https://github.com/shi-YangYang/spark-harness/issues) 反馈，请勿附上密钥或私人对话。也欢迎提交 PR，修改代码时请附上对应测试。

## 许可证

[MIT](LICENSE) © 2026 小洋
