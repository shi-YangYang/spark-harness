# spark-harness

![spark-harness](docs/banner.svg)

[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)

Spark Harness is an AI assistant that runs on your computer. Read project files, organize notes, or ask a teammate’s AI for help. Continue the same conversation from your Android phone.

[简体中文](README.zh-CN.md)

## Table of Contents

- [Install](#install)
- [Usage](#usage)
- [Contributing](#contributing)
- [License](#license)

## Install

Open your team’s relay address to go straight to the **download page**. Choose the installer for your device. No sign-in is needed to download. Your team’s server address is already set.

| Device | How to install |
| --- | --- |
| Mac (Apple silicon) | Open the `.dmg` and drag Spark Harness into Applications. |
| Windows (x64) | Double-click the `.exe` and follow the prompts. |
| Android 8.0 or later | Open the download page on your phone, download the `.apk`, then tap it to install. |

Open Spark Harness on your computer and sign in with your team account. You can also use DingTalk if your team has enabled it.

**Continue on Android:** Keep the desktop app running and online. Sign in with the same account on your phone to connect automatically. No pairing code or IP address is needed. Tap the workspace name to search for another project by name. Resume conversations, switch models, attach a workspace file or a photo, approve individual reads, ask a friend’s Agent or check usage. To stop an answer, tap Stop before leaving the app. Use your computer for system access or API keys.

**Device management:** You can sign in on one computer and one Android phone at the same time. Signing in on another computer signs out only the previous computer. Switching phones signs out only the previous phone. On your computer, open **Settings → Device management** (设备管理) to see which devices are signed in to your account or rename this computer.

**Task alerts (off by default):** On Android, turn on **Me → Task alerts** (我的 → 任务提醒) and allow notifications. Tap an alert to return to the conversation when a task finishes, stops, or needs an answer or approval. In the background Spark receives task status only, not message text. Tap **Turn off alerts** (关闭提醒) on the ongoing notification to stop. Alerts may be missed while offline or if you or Android stop the app.

Your personal conversations stay on your computer. Your phone loads messages when you open a conversation. Using Spark on your computer alone does not sync a copy of your history to the relay for mobile access.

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

**Optional: WeChat from source.** Install Git, Rust 1.99.0, CMake and your platform’s C/C++ build tools. Run `npm run build:wechat` once between `npm ci` and `npm run dev`. Desktop installers already include the WeChat plugin.

</details>

## Usage

### Turn your notes into a meeting agenda

1. Sign in to Spark. New workbenches default to **spark订阅** (Spark subscription) with `deepseek-v4.1-flash`. Once your admin sets it up, you don't need an API key. Existing workbenches keep their model choice.
2. Open the folder with your project notes, start a new chat and try this:

```text
Use this week’s project notes to draft a meeting agenda.
What’s done? What’s still open? What’s planned for next week?
Cite the source file for each item. Leave the files unchanged.
```

The Spark subscription sends your question and task context through the relay to OpenCode. The relay doesn't store these model requests or responses. The AI can read and edit files and run commands, so only open projects you trust.

**Use your own model:** Open **Settings → Models** (设置 → 模型) and choose OpenCode Go, DeepSeek or **Add model provider → Custom model API** (添加模型提供商 → 自定义模型 API). Enter your key if prompted, select **Get models** (获取模型), choose a model and save it as the default. Personal keys never go through the relay. **Test connection** (测试连通性) sends one short request that your provider may charge for.

**Search the web:** Ask the assistant to search or read a page. No separate search key is needed. On your computer, open **Easy-Search** in the sidebar or type `/easy-search` for settings. Use `/easy-search-engine` to switch sources. Search providers receive your queries, and websites receive requests for the pages you open.

**Use WeChat:** Each desktop launch signs out the previous Spark WeChat connection. Click **WeChat** (微信) in the sidebar, then **扫码登录** and scan the code with WeChat on your phone. When the badge says **已登录**, try “Check recent messages in the project group and save the latest attachment” in a personal Standard mode chat. Your model receives the results.

Even in Read Only mode, Spark saves the messages you retrieve and attachments you download locally, by account. The desktop app defaults to `~/.spark-harness/native/wechat/` on Mac and `%USERPROFILE%\.spark-harness\native\wechat\` on Windows. Nothing goes into your project unless you ask to export it. Exporting requires Workspace Write or higher.

**Full Access lets the assistant act on your WeChat requests without a second prompt, including opening red packets and accepting or returning transfers.** Try “Send both mockups from this project to the Heron WeChat group together.” You can also manage contacts, groups, Moments, favorites and stickers.

**WeChat group mentions:** Include the group and the member’s name, for example, `在微信白鹭项目组里 @林夏，提醒他下午三点到会议室` (remind Lin Xia to come to the meeting room at 3 PM). If names overlap, provide the full group nickname. To notify everyone, explicitly use `@所有人`. WeChat group permissions apply.

**Check costs:** Open **Token usage** (Token 用量) on your computer. The summary below the activity chart shows usage and estimated costs in USD for the selected period. Spark downloads OpenRouter’s public price list on demand and uses built-in rates offline. It calculates estimates locally without sending model names, usage or API keys to OpenRouter.

### Ask a teammate’s AI

1. Open **Friends** (好友), click **Add friend** (添加好友) and enter your teammate’s handle, such as `@bob`.
2. Once you’re friends, select their name and choose **Request access** (申请访问). They can review the risks in **Friend requests** (好友申请) on their computer, then allow or decline. The request doesn't include your question.
3. Once approved, ask your question in the same conversation. Your teammate’s computer needs to stay online. Their AI replies, not your teammate.

**Only grant access to people you trust.** Full access is off by default and works in one direction. A friend you approve can have your AI read and change workspace files without your approval each time. Tasks count toward your selected model's usage, and replies can include workspace data. You can revoke access in **Chat settings** (聊天设置) at any time, but this won't undo completed actions. The team server stores questions and replies without end-to-end encryption.

If an older relay doesn't support requests, your teammate can still grant access manually in **Chat settings** for your conversation.

<details>
<summary>Team admins: how do I set up the Spark subscription and ship updates?</summary>

**Spark subscription:** Open **spark订阅** at `/myadmin` on the relay, enter the OpenCode Go API key and save. All signed-in Spark users share this key's allowance. Only the relay stores the encrypted key. You can replace it on the same page.

**Relay only:** Choose **Actions → Deploy Relay → main → Run workflow** to update the service, download page and admin console together. No version input or client release is needed. [Setup and rollback](docs/relay-cd.md).

**Client release:** After merging into `main`, choose `main` in GitHub **Actions → Draft Release** and fill in both fields: `version` and `android_version_code`. For the first release, enter `0.1.0` and `1`. Increase both for each upgrade, for example to `0.1.1` and `2`. When the workflow succeeds, open the draft for that version under GitHub **Releases**. Download its two attachments and upload them under **Versions** (版本管理) at `/myadmin` on your relay:

- **`.spark`**: Under **Online update** (在线更新), review the version and confirm. This publishes updates and installers for macOS and Windows. Each app includes the workbench.
- **`.apk`**: Under **Installers** (新版本安装包), upload the Android installer without renaming it. Users can install the new APK over the existing app.

Uploads retry automatically after brief interruptions. If you refresh the page, check whether the version is already published. If not, select the same file and confirm to resume. Uploads start over if the relay restarts or the saved progress expires.

When switching to the two-platform bundle, upgrade the relay before running **Draft Release**. The updated relay does not accept older three-part `.spark` bundles.

Once the draft and both attachments are verified, the workflow creates a public Git tag (such as `v0.1.1`) on the commit it built. The release stays in draft until you publish it. Use a new version number for each rebuild.

Share the relay’s HTTPS address with your team. It redirects to `/download/`. If your proxy routes by path, forward the exact root `/`, `/download`, `/download/*`, `/myadmin` and `/myadmin/*` alongside the existing API routes. Use the same installer file for a given version.

**First-time setup:** Upgrade the relay and desktop app before connecting a phone. Restrict the GitHub environment `spark-release` to `main` and save the signing key (Ed25519 PKCS#8 PEM) as its `SPARK_UPDATE_PRIVATE_KEY` secret. Set the repository variable `SPARK_INSTALLER_RELAY_URL` to the team's HTTPS origin. Android uses a separate environment secret, `SPARK_ANDROID_SIGNING_BUNDLE_V2` (Base64 of the PKCS#8 private key PEM followed by the matching X.509 certificate PEM), and environment variable `SPARK_ANDROID_CERT_SHA256_V2` (uppercase certificate SHA-256 without colons). GitHub signs updates and the app verifies them. The relay doesn’t check signatures or need a release key, so upload only verified builds from your own release process. Keep each platform’s signing key for upgrades. Older desktop clients without a trusted key need a one-time reinstall.

**Windows signing:** Draft Release signs both the app and the installer. In `spark-release`, store the Base64-encoded encrypted PFX and its password as secrets `SPARK_WINDOWS_CERTIFICATE_BASE64` and `SPARK_WINDOWS_CERTIFICATE_PASSWORD`. Set `SPARK_WINDOWS_CERT_SHA256` to the certificate’s uppercase SHA-256 fingerprint without colons. Reuse the same self-signed certificate (`CN=Spark Harness`, RSA 3072, code signing) for upgrades. Windows may still display a warning. Local Windows builds are unsigned; install the first signed release manually if switching from an unsigned build.

**Build locally:** Check out the same commit and sign in to GitHub CLI. Run `npm run dist:mac -- --version 0.1.0` (Apple Silicon Mac) or `npm run dist:win -- --version 0.1.0` (Mac or Windows). On a Mac with the V2 signing identity, Keychain, JDK 17 and Android SDK 36 configured, run `npm run dist:android -- --version 0.1.0 --android-version-code 1`. The Android code is required. Without a version override, local builds use `package.json`. Installers go to `dist/installers/`.

Save the Ed25519 public key corresponding to the release signing private key (Base64-encoded SPKI DER) as the repository variable `SPARK_INSTALLER_UPDATE_PUBLIC_KEY`. To skip GitHub lookup, set `SPARK_INSTALLER_RELAY_URL` and the corresponding verification value: `SPARK_INSTALLER_UPDATE_PUBLIC_KEY` for desktop or `SPARK_ANDROID_CERT_SHA256_V2` for Android.

</details>

## Contributing

Need help? Ask in [Issues](https://github.com/shi-YangYang/spark-harness/issues). Leave out keys and private conversations. Pull requests are welcome. Include matching tests for code changes.

## License

[MIT](LICENSE) © 2026 小洋
