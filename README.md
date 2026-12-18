# spark-harness

![spark-harness](docs/banner.svg)

[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)

Spark Harness is a desktop AI assistant that reads your project files and lets you ask a teammate’s AI for help.

[简体中文](README.zh-CN.md)

Preparing for a weekly meeting? Ask your AI to summarize the week’s progress from your notes. Then, with a teammate’s permission, ask their AI, “What delivery date did we agree on last time?”

## Install

Ask your team administrator for the installer and an account. **The team installer already knows your server address.** You don’t need to edit a settings file or install any other software.

| Your computer | How to install |
| --- | --- |
| Mac (Apple silicon) | Open the `.dmg` and drag Spark Harness into Applications. |
| Windows (x64) | Double-click the `.exe` and follow the prompts. |

Open Spark Harness and sign in with your team account. If your team has enabled DingTalk, you can also choose **Sign in with DingTalk** (钉钉一键登录).

<details>
<summary>Changing servers or already set an address manually?</summary>

An address you set yourself takes precedence. To switch servers, set the following line in `~/.spark-harness/.env` on Mac or `%USERPROFILE%\.spark-harness\.env` on Windows. Replace the example URL with the address from your administrator:

```dotenv
SPARK_RELAY_URL=https://relay.example.com
```

To restore the installer’s default, remove any `SPARK_RELAY_URL` and `SPARK_PUBLIC_HOST` values you set. Quit and reopen the app after making changes.

</details>

<details>
<summary>No team account? Try a personal workspace from source without signing in</summary>

Install [Node.js](https://nodejs.org/en/download) (choose 24.24.0 with npm), then [download the source ZIP](https://github.com/shi-YangYang/spark-harness/archive/refs/heads/main.zip) and unzip it. Open a terminal in the folder containing `package.json` and run:

```sh
npm ci
npm run dev
```

Your personal workspace opens automatically. You don’t need a team server address.

</details>

## Usage

### Turn your notes into a meeting agenda

1. Open **Settings → API** (设置 → API). Choose DeepSeek, OpenCode Go or an OpenAI-compatible service. Enter your model and API key as prompted, then select **Save and set as default** (保存并设为默认).
2. Open the folder with your project notes, start a new chat and try this:

```text
Use this week’s project notes to draft a meeting agenda.
What’s done? What’s still open? What’s planned for next week?
Cite the source file for each item. Leave the files unchanged.
```

Your chosen model service receives your question and the material it needs for the task. The AI can read and edit files and run commands, so only open projects you trust.

### Ask a teammate’s AI

1. In **Team/Friends** (团队/好友), search for your teammate’s full handle, such as `@bob`, and add them as a friend.
2. Ask **your teammate** to turn on **Allow full access to my Agent** (允许对方完全访问我的 Agent) for you in **Chat settings** (聊天设置) and keep their app online.
3. Select their name and ask your question in **Agent chat** (Agent 聊天). Their AI replies, not your teammate.

**Only grant access to people you trust.** Full access is off by default. If you turn it on, your friend can ask your AI to read and change workspace files without your approval each time. You pay for the model usage. The team server stores questions sent to friends’ AI assistants and their replies without end-to-end encryption.

<details>
<summary>Team admins: how do I ship an update?</summary>

1. Bump the project version and merge into `main`. In GitHub **Actions → Draft Release**, select `main` and run the workflow once.
2. Download the **single `.spark` file** from the draft release. In the relay console, go to **Versions → Online update** (版本管理 → 在线更新), choose the file, review the version and confirm.
3. Existing users can check for updates in the app. Share the Mac or Windows link under **Installers** (新版本安装包) with new users. No second upload is needed. The GitHub release stays in draft.

For first-time setup, upgrade the relay. Restrict the GitHub environment `spark-release` to `main` and save the signing key (Ed25519 PKCS#8 PEM) as its `SPARK_UPDATE_PRIVATE_KEY` secret. Set the repository variable `SPARK_INSTALLER_RELAY_URL` to the team's HTTPS origin. After the first run, copy `SPARK_UPDATE_PUBLIC_KEY` from the Actions run summary to the relay. The relay only needs this public key. Keep using the existing signing key for established teams. Older clients without a trusted key need a one-time reinstall.

</details>

## Contributing

Need help? Ask in [Issues](https://github.com/shi-YangYang/spark-harness/issues). Leave out keys and private conversations. Pull requests are welcome. Include matching tests for code changes.

## License

[MIT](LICENSE) © 2026 小洋
