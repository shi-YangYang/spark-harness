# spark-harness

![spark-harness](docs/banner.svg)

[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)

Spark Harness 是一款在电脑上工作的 AI 助手。用它读文件、整理项目资料，或向同事授权的 AI 提问。出门后，用 Android 手机就能接着聊。

[English](README.md)

## 目录

- [安装](#安装)
- [使用](#使用)
- [参与贡献](#参与贡献)
- [许可证](#许可证)

## 安装

打开管理员发来的中转站地址，即可进入**下载页**。选择适合你设备的安装包。下载无需登录，安装包已设好团队地址。

| 设备 | 安装方法 |
| --- | --- |
| Mac（Apple 芯片） | 打开 `.dmg`，把 Spark Harness 拖到「应用程序」 |
| Windows（x64） | 双击 `.exe`，按提示安装 |
| Android 8.0 及以上 | 用手机打开下载页，下载并打开 `.apk`，按系统提示安装 |

先在电脑打开 Spark Harness，用管理员提供的团队账号登录。团队已启用钉钉时，也可以用钉钉登录。

**在手机上继续**：保持电脑开机、联网并运行 Spark，用同一账号登录手机即可自动连接，无需扫码或填写电脑 IP。点顶部工作区名称可按名称搜索并切换项目。手机能接着原会话提问、切换模型、附上工作区文件或照片、确认单次读取、联系好友 Agent 和查看用量。离开应用不会中止电脑上的任务，需要中止时请点「停止生成」。系统操作和密钥管理请回电脑处理。

**设备管理**：每个账号可以同时登录一台电脑和一部 Android 手机。换电脑登录时，旧电脑会自动退出，手机不受影响；换手机也只会让旧手机退出。在电脑版「设置 → 设备管理」查看当前账号登录的设备，或给本机改名。

**任务提醒（默认关闭）**：在手机「我的 → 任务提醒」中开启并允许通知。任务完成、中断、等待回答或审批时，点通知就能回到对应会话。后台只接收任务状态，不读取聊天正文。点常驻通知上的「关闭提醒」即可停用。断网、强行停止应用或系统回收进程时，提醒可能无法送达。

个人会话保存在电脑上，手机打开会话时才按需加载。只用电脑时，不会为手机向中转站同步一份聊天记录。

<details>
<summary>需要换服务器，或以前手动配过地址？</summary>

桌面版手动设置的地址优先。要改用其他服务器，在 Mac 的 `~/.spark-harness/.env` 或 Windows 的 `%USERPROFILE%\.spark-harness\.env` 中设置以下一行，把示例网址换成管理员提供的地址：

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

**可选：从源码使用微信。** 先安装 Git、Rust 1.99.0、CMake 和本机的 C/C++ 编译工具。在 `npm ci` 之后、`npm run dev` 之前运行一次 `npm run build:wechat`。桌面安装包已内置微信插件，无需额外编译。

</details>

## 使用

### 整理一份周会提纲

1. 登录 Spark。新工作台默认使用「spark订阅」的 `deepseek-v4.1-flash`。管理员开通后，你不用填密钥。已有工作台保留原来的模型选择。
2. 打开存放项目笔记的文件夹，新建会话，试试这样问：

```text
请根据本周的项目笔记整理一份周会提纲：
哪些事已经完成？还有哪些问题？下周要做什么？
每项标出来源文件，不要修改原文。
```

「spark订阅」会通过中转站把问题和任务所需的上下文发给 OpenCode。中转站不保存这些模型请求和回复。AI 可以读写文件、运行命令，请只打开你信任的项目。

**用自己的模型**：打开「设置 → 模型」，选择 OpenCode Go、DeepSeek，或点「添加模型提供商 → 自定义模型 API」。按提示填写密钥，点「获取模型」，选好后设为默认。个人密钥不经过中转站。「测试连通性」会发送一条简短请求，服务商可能收费。

**联网查资料**：直接让助手搜索或阅读网页，无需另配搜索密钥。电脑端点侧栏「Easy-Search」或输入 `/easy-search` 打开设置，输入 `/easy-search-engine` 切换搜索来源。联网时，搜索服务会收到查询词，访问的网站会收到相应的网址请求。

**使用微信**：电脑版每次启动都会退出上次的微信连接。点击左侧「微信 → 扫码登录」，用手机微信扫码。看到「微信」右侧显示「已登录」后，回到标准模式的个人会话，试试「查一下项目群最近的消息，保存最新的附件」。查询结果会提供给当前模型。

「仅可查看」也能保存消息和附件。查到的消息和下载的附件按账号保存在本机，桌面版默认位置是 Mac 的 `~/.spark-harness/native/wechat/` 或 Windows 的 `%USERPROFILE%\.spark-harness\native\wechat\`。只有明确要求导出时才写进项目，需「工作区内修改」或更高权限。

**「完全权限」下，助手会直接执行你要求的微信操作，不再逐项确认，包括拆红包、收款和退回转账。** 你可以说「把项目里的两张效果图一起发到微信白鹭项目组」，也能管理联系人、群聊、朋友圈、收藏和表情。

**微信群提醒**：直接说「在微信白鹭项目组里 @林夏，提醒他下午三点到会议室」。同名时补充完整群昵称。要提醒全群，明确写 `@所有人`，能否发送取决于你的微信群权限。

**查看成本**：在电脑版打开「Token 用量」，在活动图下查看所选时段的用量和美元估算。应用按需下载 OpenRouter 公开价目表，离线使用内置价格。估算在本机完成，不向 OpenRouter 发送你的模型名、用量或密钥。

### 向同事的 AI 提问

1. 在「好友」里点「添加好友」，输入同事的账号（如 `@bob`）。
2. 成为好友后，点同事的名字，选择「申请访问」。对方在电脑的「好友申请」里查看风险，决定允许或拒绝。申请不会发送你的问题。
3. 对方允许后，直接在原对话里提问。请对方保持电脑在线，回答你的是对方的 AI。

**只向信任的人授权。** 完全访问默认关闭，只对你允许的好友单向开放。对方能让你的 AI 直接读写工作区，无需你逐次确认。任务会消耗你所选模型的额度，回复可能包含工作资料。可随时在「聊天设置」中撤销访问，但不能撤回已执行的操作。团队服务器会保存问题和回复，不提供端到端加密。

旧版服务不支持申请时，对方仍可打开与你的对话，在「聊天设置」里手动允许访问。

<details>
<summary>团队管理员：如何开通「spark订阅」和发布新版？</summary>

**spark订阅**：在中转站 `/myadmin` 打开「spark订阅」，填写 OpenCode Go API Key 并保存。所有已登录的 Spark 用户共享这把 Key 的额度。密钥只在中转站加密保存，之后可在同一页更换。

**只更新中转站**：在 GitHub 选择 **Actions → Deploy Relay → main → Run workflow**，一次更新中转服务、下载页和管理台。不需要填写版本，也不会发布客户端。[首次配置与回退](docs/relay-cd.md)。

**发布客户端**：合入 `main` 后，在 GitHub **Actions → Draft Release** 选择 `main`，手动填写 `version` 和 `android_version_code`，两项必填。首版填 `0.1.0` 和 `1`，以后每次升级都要提高两项，例如 `0.1.1` 和 `2`。打包成功后，在 GitHub **Releases** 中打开对应版本的草稿，下载仅有的两个附件，在中转站 `/myadmin` 的「版本管理」分别上传：

- **`.spark`**：在「在线更新」核对版本并确认。同步发布 macOS 和 Windows 的在线更新与安装包。工作台随应用一起更新。
- **`.apk`**：在「新版本安装包」上传原文件名的 Android 安装包。用户下载新版 APK 即可覆盖安装。

短暂断网时，上传会自动重试。如果刷新了页面，先查看版本是否已发布。未发布时，重新选择原文件并确认即可续传；中转重启或暂存过期后需从头上传。

首次切换到双平台更新包时，先升级中转站，再运行 **Draft Release**。新版中转站不接受旧的三段式 `.spark` 包。

草稿和两个附件核对通过后，GitHub 会为本次构建的提交创建公开标签（如 `v0.1.1`）。Release 仍是草稿，由你决定何时公开。重新打包请使用新版本号。

将中转站 HTTPS 地址分享给团队，打开后会自动跳转到 `/download/`。如果反向代理按路径分流，请保留原有接口转发，另转发根路径 `/`（精确匹配）、`/download`、`/download/*`、`/myadmin` 和 `/myadmin/*`。同一版本的安装包要用同一份文件。

**首次设置**：升级中转站和电脑版后，手机才能连接。在 GitHub 创建仅允许 `main` 发布的 `spark-release` 环境，把发行私钥（Ed25519 PKCS#8 PEM）保存为环境 Secret `SPARK_UPDATE_PRIVATE_KEY`，把团队 HTTPS 地址保存为仓库变量 `SPARK_INSTALLER_RELAY_URL`。Android 另用环境 Secret `SPARK_ANDROID_SIGNING_BUNDLE_V2`（PKCS#8 私钥和对应的 X.509 证书按顺序拼接 PEM 后做一次 Base64 编码）与环境变量 `SPARK_ANDROID_CERT_SHA256_V2`（证书 SHA-256，大写、无冒号）。GitHub 签名，客户端验证更新。中转站不验签，不需要发行密钥，只上传自己确认过的正式安装包和更新包。升级请沿用各平台原签名；未配置过公钥的旧桌面客户端需先安装一次新版。

**Windows 签名**：Draft Release 自动签署主程序和安装包。在 `spark-release` 中，将加密 PFX 的 Base64 和密码分别保存为 Secret `SPARK_WINDOWS_CERTIFICATE_BASE64`、`SPARK_WINDOWS_CERTIFICATE_PASSWORD`，把证书 SHA-256 指纹（大写、无冒号）保存为变量 `SPARK_WINDOWS_CERT_SHA256`。升级沿用同一张自签名代码证书（`CN=Spark Harness`，RSA 3072）。Windows 仍可能提示风险。本地 Windows 开发包不签名，从未签名版切换时请手动安装首个签名版。

**本地打包**：在同一提交下登录 GitHub CLI。桌面用 `npm run dist:mac -- --version 0.1.0`（Apple Silicon Mac）或 `npm run dist:win -- --version 0.1.0`（Mac 或 Windows）。在已配置 V2 签名、Mac 钥匙串、JDK 17 和 Android SDK 36 的 Mac 上，用 `npm run dist:android -- --version 0.1.0 --android-version-code 1`。Android 编号不能省略。本地省略版本号时默认用 `package.json`，成品在 `dist/installers/`。

将发行私钥对应的 Ed25519 公钥（Base64 编码的 SPKI DER）保存为仓库变量 `SPARK_INSTALLER_UPDATE_PUBLIC_KEY`。如不通过 GitHub 读取配置，请同时设置 `SPARK_INSTALLER_RELAY_URL` 和对应的校验信息：桌面用 `SPARK_INSTALLER_UPDATE_PUBLIC_KEY`，Android 用 `SPARK_ANDROID_CERT_SHA256_V2`。

</details>

## 参与贡献

使用中遇到问题？欢迎在 [Issues](https://github.com/shi-YangYang/spark-harness/issues) 反馈，请勿附上密钥或私人对话。也欢迎提交 PR，修改代码时请附上对应测试。

## 许可证

[MIT](LICENSE) © 2026 小洋
