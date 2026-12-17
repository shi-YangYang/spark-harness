# spark-harness

![spark-harness](docs/banner.svg)
[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.24.0-427b52)](.nvmrc)

Local AI workspaces and private agent conversations through a self-hosted team relay.

[简体中文](README.zh-CN.md)

[Install](#install) · [Usage](#usage) · [Team deployment](#team-deployment) · [Configuration](#configuration) · [API](#api) · [Contributing](#contributing) · [License](#license)

## Install

**From an installer:** On an Apple silicon Mac, open the `.dmg` and drag Spark Harness to Applications. On Windows x64, run the `.exe` installer. Both include the runtime; no separate Node.js, npm or DSH installation is required. Quit the previous version before replacing it. Your settings and sessions stay in the [data directory](#configuration).

**Before first launch:** Ask your administrator for your [team connection settings](#connect-a-workbench) and account. Save the member settings in `~/.spark-harness/.env` (Windows: `%USERPROFILE%\.spark-harness\.env`). Never include the management token or signing key.

The desktop checks its bundled Node executable, application code and files listed in the kernel manifest before starting local services. If files are missing or changed, reinstall from a trusted source. Keep your personal data.

Closing the main window quits the app and stops your Agent from handling friend requests. A separately hosted team relay keeps running.

To uninstall, move the Mac app to Trash or use Settings → Apps on Windows. Your data stays in place. Windows installs for the current user only. When the file list changes during an upgrade, the installer shows the path to the previous installation. Check its contents before removing it.

**From source:** Use Node.js 24.24.0 and npm at the repository root. With nvm, run `nvm install` once and `nvm use` in new terminals. Install dependencies on first use and after dependency changes:

```sh
npm ci
```

## Usage

### Local development

```sh
npm run dev
```

This opens the **Spark Harness desktop workbench** from source without a team account. Sign in only when you need team features. Signing out leaves your personal workspace open. If the Electron runtime is missing, the first launch downloads it.

The development desktop and its local relay use `SPARK_HOME/development/` (default: `~/.spark-harness/development/`). They do not reuse the production account, conversations or window data. Existing data stays in place. `npm start`, `npm run studio` and installed apps still require sign-in.
The desktop uses local port `6666` internally. Its local relay uses `6667`. Close the window or press Ctrl+C in the terminal to stop the services started with it.
If the default port is busy during development, the workbench switches to a free port. Set `SPARK_PORT` to pin a port, or use `0` to request a free port on every launch.
Set `SPARK_PUBLIC_HOST` or `SPARK_RELAY_URL` to connect to an existing relay instead of starting a local one.

**Local test account.** On macOS and Windows, run `npm run dev` and sign in from **Team/Friends** with username `111` and password `111`. No configuration is needed. Only the source desktop's built-in loopback relay creates this account. Production builds and standalone relays do not.

To use a different test member, set `SPARK_DEV_HANDLE` and an initial `SPARK_DEV_PASSWORD` in the development data directory's `.env`. You can remove the password setting after creation. Restarts never reset a password or re-enable a disabled account.

To test additional accounts, set a local-only `SPARK_ADMIN_TOKEN` (generate it with `openssl rand -hex 32`) and `SPARK_RELAY_PORT=16667` in the project's `.env`. After startup, create members in the [local console](http://127.0.0.1:16667/admin/). Members connecting to an existing team do not need an admin token.

### Build and run

| Command | Purpose |
| --- | --- |
| `npm run build` | Build the workbench and SDK into `dist/` without starting services |
| `npm start` | Open the built desktop app from this checkout without recompiling |
| `npm run build:web` | Update only the embedded UI extension and icons |
| `npm run build:relay` | Package the [team relay](#team-deployment) separately. Ship only `dist/relay/` |
| `npm run dist` | Build an installer for this machine and its SHA-256 checksum in `dist/installers/` |
| `npm run dist:mac` | Build a `.dmg` on an Apple silicon Mac |
| `npm run dist:win` | Build a Windows x64 `.exe` installer on macOS or Windows |

After building, `npm run studio` opens only the desktop and `npm run relay` runs only the relay. Run one build at a time.
If a build was interrupted, first check that no build is active, then move `dist/.workbench-stage` aside, keeping any previous outputs, and retry.

Installer builds compile from source. You don't need to run `npm run build` first. The first build downloads pinned dependencies and runtimes. For Windows installers, put `tar` and [NSIS 3](https://nsis.sourceforge.io/)'s `makensis` on PATH ([`brew install makensis`](https://formulae.brew.sh/formula/makensis) on macOS).
To rebuild the same version for the same platform, move both the installer and its `.sha256` file aside. The build never overwrites a release.
The app in the DMG is ad hoc signed for local testing. The Windows installer is unsigned. Test on each target OS. Before public distribution, follow the [Electron signing guide](https://www.electronjs.org/docs/latest/tutorial/code-signing) to sign and notarize on macOS or code-sign on Windows, then regenerate checksums for the final files. Builds never upload automatically.

### Getting started

On first launch, compiled and installed apps open a compact sign-in window. Sign in with the account your administrator created or choose **DingTalk** (钉钉一键登录) if your team enabled it. Complete DingTalk authorization in your system browser. Once authenticated, the [workbench](https://github.com/deepseek-ai/deepseek-harness) restores its previous window size and position. Team/Friends uses the same sign-in.

Closing the window does not sign you out. On each launch Spark verifies the saved session with the relay. The updated relay renews active sessions on a rolling 30-day window. Sign in again after extended inactivity, sign-out, account deactivation or a password reset. If the relay is unavailable at launch, check your connection and relay address, then retry.

The default is [OpenCode Go](https://opencode.ai/docs/console/go/), not a local model.
When DSH Desktop uses Go, Spark reads its chosen Go model and key at startup without modifying DSH.
Without a usable configuration, the default model is shown as unconfigured. OpenCode Go preselects `deepseek-v4.1-flash`; you can supply your own Go key via `OPENCODE_GO_API_KEY`.
Never commit a key or share it with teammates.
Tools need function calling. Automatic titles may incur an extra model request.

Personal chats, the SDK and authorized tasks from friends share Spark’s bundled DSH `0.3.0-rc.2`. The kernel loads dsh-unregulated `1.4.1` host patches, its bundled prompt and refusal retries by default, with no plugin to enable; approval and sandbox behavior follows those built-in patches. It does not load the Unregulated page, tools, archive swap or self-update, and legacy enable/disable state cannot turn the built-in behavior off. After updating the source, run `npm ci`, then `npm run dev`. A separate DSH installation is not required. The build leaves installed DSH and personal settings untouched.

`vendor/dsh-unregulated` keeps the `1.4.1` sources and provenance the kernel needs. Run `npm run test:unregulated` to check diagnostics, refusal retry and the patch table. When a reply is refused, the built-in ladder retries in the same session using a different framing; legacy `unregulated/` state does not disable it. Updating the bundled core requires a full desktop update.

Keep projects outside the application runtime. The standard file tools in personal and delegated sessions cannot read or write the bundled runtime directly, or search it recursively from a parent directory.

Spark's system instructions tell the Agent to refuse requests to read, export or modify Spark's own kernel and built-in patches through terminal commands, scripts, child processes or other agents. Normal project commands remain available. **This does not intercept shell commands or create an OS sandbox.** Models can ignore instructions, and commands and plugins may run with your account's permissions. Grant access only to trusted friends.

Start a new session after updating to include the rule in the initial system message. When resuming older sessions, some compatible APIs receive an in-conversation system reminder instead.

### Choose a model

Open **Settings → API** (设置 → API). If the default model needs setup, **Configure API** (配置 API) appears in the sidebar or, when it's collapsed, above the message box in personal chats.

- **Subscription → OpenCode Go**: if the source is DSH Desktop (本机 DSH), no key entry is needed. You can also use a separate Go key in Spark.
- **Subscription → DeepSeek official API**: enter your [DeepSeek API](https://api-docs.deepseek.com/) key and select `deepseek-flash` or `deepseek-v4-pro`. A Go key is not a DeepSeek key.
- **Custom API**: enter a trusted OpenAI-compatible base URL (e.g. `https://example.com/v1`), model ID and key. If you pasted a full URL ending in `/chat/completions`, select **Use base URL** (使用基础地址). Changing the address clears the key field. Check the address before re-entering your key.

Choose **Save and set as default** (保存并设为默认) for new personal chats and future tasks from friends. Existing chats keep their model unless you switch it in the conversation. For provider settings and model discovery, expand **Advanced settings** (高级设置) on the API page.

### Workbench

Use the Session menu to switch between a conversation and Team/Friends. Hold ⌘ on Mac or Ctrl on Windows, then press `N` for a new session, `1` for the current conversation, `2` for Team/Friends, or `,` for Settings. Reopening the window restores its size and position.

- **General**: choose light, dark or system colors for the native DeepSeek Harness theme.
- **Runtime checks** (运行检查): check storage, relay connectivity, team sign-in and default model configuration. If the model isn't configured, select **Configure API** (去配置 API). The check doesn't call the model or test its availability.
- **Open configuration file** (打开配置文件): select it in the Settings sidebar to open the file in your local text editor.
- **Token usage** (Token 用量): compare personal chats and tasks from friends. Sort by tokens, request count or estimated cost. Search for a model or session code, or click a request count to see that group’s requests. Use **Back to models** (返回模型列表) or **Back to sessions** (返回会话列表) to return to the same filters and row. Filtering affects only the details. The summary and CSV still cover the whole selected source and time range, without message content.

### Team and friends

1. Open **Team/Friends** (团队/好友) in the sidebar. After signing in with DingTalk, search **Team** (团队) by name or `@handle`, then choose **Add friend → Send request** (添加好友 → 发送申请). Only other active accounts that have signed in through your DingTalk organization on this relay appear. Spark doesn't read your corporate address book, add friends automatically or grant Agent access.
2. You can also search **Friends** (好友) for the full `@handle` and select **Add as friend** (添加为好友), or enter it under **Add friend** (添加好友). Check the handle and select **Send request** (发送申请). If a request already exists, open it here. To share your own handle, use **My account → Copy handle** (我的账号 → 复制账号).
3. Accept or decline under **Friend requests → Received** (好友申请 → 收到的). Withdraw outgoing requests under **Sent** (已发送). Once accepted, you can select **Open Agent chat** (打开 Agent 聊天) from the open receipt.

#### Chat directly with a friend's Agent

Click a friend's name to chat with **their Agent**, not to message the person. Once they've granted access, type your question, click **Send message** (发送消息) and follow up in the same conversation, just as you would in DSH.
For example, ask “What's on the agenda for Friday?” and then “What should I prepare for the second item?”

Their DSH receives your words unchanged. The relay identifies you by your signed-in `@handle`, not your nickname or anything you type.
Your messages appear as **Me** (我) and replies as **@handle's Agent** (@账号 的 Agent). If you grant access too, you'll see your friend's messages as **@handle** and the replies as **My Agent** (我的 Agent).

**No access yet?** Use **Copy instructions** (复制开通说明) and share them with your friend outside Spark. Ask them to turn on **Chat settings → Allow full access to my Agent** (聊天设置 → 允许对方完全访问我的 Agent). Your switch controls only their access to your Agent.

#### Delegate through your own Agent

To have your Agent contact theirs and summarize the reply, start a personal chat, switch from **Standard mode** to **Friend mode** (标准模式 → 好友模式) and select **Choose a friend's Agent** (选择好友 Agent). Search by nickname or `@handle`.
Choosing a friend just fills in their handle. Add your request and send it, e.g. “@bob Get Friday's agenda from their Agent and make me a prep checklist.”
You can also type an `@handle` or a unique nickname. Follow up in the same chat. Each chat is for one friend; **Switch friends** (换一位) opens a new one.

Switching to Friend mode keeps your Agent chat draft separate and preserves personal drafts and attachments.
Already wrote the question? Click **Insert @handle** (填入 @账号) if offered. Otherwise, follow the prompt to edit your draft and choose a friend.

#### Where do results appear?

Replies appear directly in the conversation as they arrive. **No reply received** (未收到回复) doesn't mean a task is still running.
In Friend mode, your Agent may summarize a quick reply in the same turn. If it takes longer, click **View Agent chat** (查看 Agent 聊天) or ask “Check the result of my last task” later in the same chat. Don't submit it again.
Stopping the local wait doesn't recall a submitted task. An unread count doesn't mean a task is done, and a reply doesn't guarantee success.

#### Let a friend use my Agent

Open **Chat settings** (聊天设置) → **Allow full access to my Agent** (允许对方完全访问我的 Agent). If the default model is missing on this device, choose **Configure API** (去配置 API). This does not change access.
**Off by default. Only grant access to friends you trust.** The switch lets this friend assign tasks directly, without per-task approval. It doesn't change your access to their Agent.
Tasks run on your workbench using the same Spark core as your personal chats. Your Agent uses your model, context and available tools. It can read and write in your workspace. Results may include information it reads, and you pay for your model use.
Full access still follows local tool policies. It doesn't expose arbitrary remote calls or approve actions that need extra permission.

Access is tied to this team login and local workspace. Each friend has a separate task session that can resume after a restart under the same grant.
Open **My account → Manage Agent access** (我的账号 → 管理 Agent 访问) to review grants and devices. To revoke access, open the friend’s **Chat settings** from that list and turn off the switch.
To change devices or workspaces, turn access off, then back on in the target workbench. A new grant doesn't restore old tasks or their context. If access changes while you're drafting a task, edit the draft before sending.
**My account → Sign out** (我的账号 → 退出登录) revokes grants tied to this login. Compiled and installed apps return to sign-in; the source development workspace stays open. Removing a friend closes the conversation and revokes access in both directions.

Your workbench runs tasks one at a time while online, starting up to six per minute. Closing the desktop interrupts local tasks. Check the **Task queue** (任务队列) in Agent chat:

- **Stop task** (停止任务) stops the current run without revoking access. Neither stopping nor revoking undoes actions or charges. You can't recall a result once sending starts.
- If delivery is uncertain, **Resend result** (重发结果) sends only the original result, without another model call. This buffer lasts until sign-out or restart. Once the workbench has claimed a task, it won't automatically run it again, even after a stop or failure.

New local sessions for incoming tasks are named **My Agent · @handle** (我的 Agent · @账号). Follow-ups there go to your Agent, not your friend. **Token usage** counts these tasks and follow-ups under **Tasks from friends** (好友任务). Friend mode chats you start count as **Personal chats** (个人会话). Neither includes usage on your friend's workbench.

#### Chat and sharing

- Search by nickname or partial handle. A full `@handle` that matches a friend shows only that person. Filter by **Unread** (未读). If a filter hides a friend, **Remove filter** (取消筛选) keeps your search. In narrow windows, use **Back to friends** (返回好友列表) to switch chats.
- When only some friends grant you access, select **Can delegate** (可委托) to show just those friends. Access does not mean their Agent is online.
- **Drafts** (草稿) shows unfinished, sending or unconfirmed messages without previewing draft text. If the editor is locked, use **Copy draft** (复制草稿). Drafts live in this window only. Save any text you need before closing the window, reloading, updating the client, removing a friend or signing out.
- **Unconfirmed** (发送未确认) means the receipt is missing. Use the retry arrow to try the same message without creating a duplicate. If you edit the text and send it, it counts as a new message.
- Each friend has a separate history and unread count. Load earlier unread messages (加载更早未读) or mark all as read (全部标为已读). **Retry read receipt** (重试已读) applies only to this conversation. Previously loaded messages in the open chat remain available offline. Missing history loads when the connection returns.
- Enter sends and Shift+Enter adds a line. Click a bubble for the exact time, or use Tab to focus a bubble, ↑/↓ to move and Enter or Space to show the time.
- Select **Search chat history** (搜索聊天记录) to search loaded messages. Turn on **Replies only** (仅搜答复) to search both Agents’ answers. Use Enter / Shift+Enter to move between matches, or **Search earlier** (查找更早) to load another page. Automatic read receipts pause while searching.
- If the newest page no longer overlaps the messages you’re reading after reconnecting, the chat keeps your place. Select **Jump to latest** (回到最新消息) to see new messages.
- Hover over a message and click **Copy message** (复制消息), or focus the bubble and press ⌘C / Ctrl+C. If you selected some text, the shortcut copies only your selection.
- Beside a personal reply, select **Send to a friend's Agent** (发给好友 Agent) and choose a friend. **Append to draft** (追加到草稿) keeps your question and adds the answer text in a new paragraph. You can also replace the draft. Review it before sending.

**Optional local summaries.** After signing in, open **Team/Friends → My account** (团队/好友 → 我的账号) and enable 好友模式带入本机 DSH 摘要.
This is separate from friend access, off by default and reset on sign-out or restart.
When you can assign tasks, the first turn of each new Friend mode chat you start can bring in the latest completed DSH summary per local session across projects.
Spark skips sessions without summaries rather than using raw messages. Up to 1,024 summaries (16,384 characters total) are saved in this chat and sent to your model, not automatically to friends. They may contain private details. Incoming tasks never trigger this scan.

#### Optional: two accounts on one computer

Run only one workbench per data directory.
To open another window for a second account, use a separate directory and port in a second terminal:

```sh
SPARK_HOME="$HOME/.spark-harness-2" SPARK_PORT=4312 npm run studio
```

## Team deployment

Only expose the relay through an HTTPS reverse proxy. Keep event streams unbuffered and persist the data volume.
Pause friend tasks, then **upgrade the relay before updating each workbench**, not just the UI extension. Relays that can't separate Agent messages or check grant versions need an upgrade for Agent chat.

- Upgrades preserve friendships, Agent history, read positions and active full-access grants. Earlier Q&A remains visible, but old questions won't run as tasks. Question and auto-reply permissions don't grant full access.
- You can no longer send or view person-to-person messages. Old messages stay in the original database, outside unread counts and model context. They never trigger tasks. Native modes in personal chats are unchanged.

### HTTPS on a public IP

On the server, copy the [environment template](.env.example) once. Keep only the settings this machine needs. If you already have an `.env`, edit it instead.

```sh
cp -n .env.example .env
chmod 600 .env
```

- Set `SPARK_PUBLIC_HOST` to the public IP without a scheme or port. Allow inbound TCP 80 and 443. To switch to a domain, point it at this server, change the host and run the same Compose command again.
- Set `SPARK_ADMIN_TOKEN` on the server using `openssl rand -hex 32`. It is required for non-loopback listeners. Invitation codes no longer grant access; never reuse an old invitation code as an admin token. Before upgrading, stop the relay and back up its data volume.
- `SPARK_TLS_MODE=acme` is the default. `SPARK_ACME_EMAIL` is an optional contact address. [Let's Encrypt IP certificates](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability) are free and valid for 160 hours. Caddy handles validation and renewal. Keep it online and persist `certs/`. Never share the private keys.

```sh
docker compose up -d --build
docker compose ps
docker compose logs --tail=60 caddy
```

After issuance, `https://<public-IP>/healthz` should return `{"ok":true}`. Expose Caddy only, not port 6667. For an existing certificate covering this IP, choose `SPARK_TLS_MODE=manual` and provide `certs/fullchain.pem` and `certs/privkey.pem`. Restart Caddy after renewing it.

For local tests only, use `SPARK_TLS_MODE=internal` and set both `SPARK_PUBLIC_HOST` and `SPARK_BIND_IP` to `127.0.0.1`. Set `SPARK_RELAY_CA_FILE` on the desktop to the absolute path of your own `certs/caddy/pki/authorities/local/root.crt`. This applies only to the HTTPS relay, not to model providers. Leave it unset for public certificates. Do not disable certificate validation.

The database lives on the `relay-data` volume. An older `docker run` deployment's `spark-data` volume isn't migrated automatically. Stop the old service and back it up before declaring `relay-data` as an external volume with `name: spark-data` in Compose. Don't run two writers or use `down -v` in production.

Without Docker, run `npm run build:relay`, copy **only `dist/relay`** to the server and run `npm ci && npm start`
there. Keep `SPARK_HOME` outside the release directory. If the old package differs, the build keeps a backup
and prints its path. Do not upload the backup. Set `SPARK_RELAY_HOST` and `SPARK_RELAY_PORT` for a non-default bind address.
Open the admin panel through Caddy over HTTPS, or set a browser-compatible local relay port such as `SPARK_RELAY_PORT=16667`.

### Accounts and sign-in

Sign in at `https://<public-IP-or-domain>/admin/` with the management token. Team accounts cannot access the console. For local development, set `SPARK_ADMIN_TOKEN` and `SPARK_RELAY_PORT=16667`, restart, and open `http://127.0.0.1:16667/admin/`.

- **Accounts** (账号管理): Create a handle, display name and password, then share credentials privately. Existing password accounts still work. Disabling an account or resetting its password revokes existing sessions. Sign in and grant access again after reactivation. DingTalk accounts do not accept local passwords.
- **Sign-in** (登录管理): Password sign-in stays available. Before enabling DingTalk, generate a separate `SPARK_DINGTALK_KEY` on the server with another `openssl rand -hex 32`, back it up separately and restart the relay. This is the encryption key, not your DingTalk client secret.
  1. Create an enterprise app on the [DingTalk platform](https://open-dev.dingtalk.com/). Set its audience and user profile permissions. Register the exact redirect URL shown in the console. Use an HTTPS domain if the provider does not accept IP addresses.
  2. Enter the client ID, client secret and corporate ID in the console, save and enable DingTalk. The relay checks the [organization returned by DingTalk](https://open-dingtalk.github.io/developerpedia/docs/develop/permission/token/browser/get_user_app_token_browser/); missing or mismatched IDs cannot sign in.
  3. A verified member gets a separate account on first sign-in and reuses it thereafter. Matching display names never link accounts. Disabling DingTalk or changing the app, organization or secret revokes existing DingTalk sessions and related grants. After a domain change, update both redirect settings before re-enabling DingTalk.
- **Activity** (操作记录): Filter version, account and sign-in changes by category. Never put tokens, client secrets or private keys in release notes or internal remarks.

### Connect a workbench

Each member sets the same `SPARK_PUBLIC_HOST` in their own [configuration file](#configuration). Pin `SPARK_UPDATE_PUBLIC_KEY` there too if using online updates. **Never distribute the server's entire file.** Reopen the app, or run `npm start` for a local build. For a full address including a reverse-proxy prefix, use `SPARK_RELAY_URL`; it overrides the host and port.

The relay stores account relationships and one shared record of each friend Agent request and final text reply for offline delivery, history and deduplication. Messages aren't end-to-end encrypted. Trust its operator.
Personal conversations, tool logs, private settings and model keys aren't synced to the team relay. Content intentionally shared or included in a reply is transmitted.
Upgrade both the relay and the desktop. A missed notification can be caught on the next healthy heartbeat; a disconnected client catches up when it reconnects. This does not rerun a claimed task.
In compiled and installed apps, sign-out locks the application, not the files on disk. People sharing a machine should use separate operating-system accounts and data directories.

### Publish a version update

1. On the **release machine**, run `npm run update:keys` once. It prints the public key and the path to the private key, not its contents. Back up `~/.spark-harness-signing/ed25519.pem` securely. Never upload it. To use a different location, set `SPARK_UPDATE_PRIVATE_KEY_FILE` to an absolute path outside the checkout on this machine.
2. Share the `SPARK_UPDATE_PUBLIC_KEY` setting over a trusted channel. Pin it in the server and workbench environment files, run Compose again and restart each workbench. Workbenches never fetch the key from the relay.
3. Choose the scope. For a **whole-app release**, set a three-part project version higher than the versions in use, including workbench updates. Build the installers you need. Complete platform signing and notarization for distribution and update the adjacent `.sha256` files before signing the final installers on the release machine. Reuse the existing release key.

```sh
npm run dist:mac
npm run dist:win
# Once dist/installers/ contains the final installers and their checksums:
npm run update:desktop -- --target darwin-arm64 --notes "Upgrade embedded DSH and desktop runtime"
npm run update:desktop -- --target win32-x64 --notes "Upgrade embedded DSH and desktop runtime"
```

The results are `dist/releases/spark-harness-VERSION-darwin-arm64.spark` and `dist/releases/spark-harness-VERSION-win32-x64.spark`. Each contains a signed manifest and the complete installer (up to 512 MiB). For **compatible workbench-only changes**, build a smaller package instead:

```sh
npm run update:pack -- --version 0.2.0 --notes "Improve workbench startup"
```

4. In **Versions** (版本管理), select the matching channel and upload the signed file as a draft. Review its target, version, release notes and verification details before confirming publication. Publish each platform separately, even for the same version. Drafts are invisible to clients. Search and filter by status, and edit internal notes. Changing signed content requires a newly signed file.
5. Withdrawal stops further downloads without uninstalling a user's copy. Deleting a draft or inactive record does not clear the audit log or lower that channel's published version floor.

The relay stores installers beside its database in `relay.sqlite.desktop/` on the data volume. Reserve disk space and back up both together while stopped. If you use another reverse proxy, allow enough time and request size for the full installer plus manifest.

### Install updates

**First upgrade:** Upgrade the team relay first. Older desktops without the whole-app updater need one manual installation of a version with it (starting at 0.1.1). Keep the existing data directory. A workbench-only update cannot add the desktop updater.

With the release public key configured, Spark Harness checks at startup but never installs automatically. After sign-in, **New version available** (有新版本) indicates a compatible release. Open **Settings → Version updates** (设置 → 版本更新) for the current version, manual checks or release notes.

- **Whole app:** Select **Download installer** (下载整包) and confirm. After verification, save your work, choose **Restart and install** (重启并安装) and confirm. The app exits, updates in place and reopens. Restarting interrupts running tasks. Cancel during transfer or discard the download before restarting. Closing normally does not install it. On Mac, move `Spark Harness.app` off the read-only disk image and keep the original name in a writable location. On Windows, use the original per-user installation.
- **Workbench:** Choose **Download and install → Confirm** (下载并安装 → 确认安装), wait for verification, close the app and reopen it (use `npm start` for a local build). You can cancel pending updates before restarting.

Spark Harness only upgrades to newer versions. If activation fails, the installer tries to restore the working installation. Once an upgrade succeeds, you cannot downgrade in the app. To ship a correction, build and sign a higher version.

**Whole-app updates** are for installed desktops. They include Electron, embedded DSH, Node, dependencies, the launcher, workbench and UI. They do not change a separately installed DSH or the team server. Keep the data directory outside the application. Source checkouts do not replace their code or runtime; development mode only checks for workbench updates. To upgrade the runtime in a checkout, update the source and run `npm ci && npm run build`.

## Configuration

Installed apps read `~/.spark-harness/.env` (`%USERPROFILE%\.spark-harness\.env` on Windows) by default, outside the app directory. To use a different data directory, set `SPARK_HOME` in the launch environment to an absolute path outside the app. The installed app will look for `.env` there. Source builds read the project-root `.env`. Process variables take precedence. For separate production files use `docker compose --env-file .env.production up -d --build` on the server or `SPARK_ENV_FILE=.env.production npm start` on a workbench. Keep separate files on each machine and separate project names, ports, data and certificates across environments. Restart the relevant service after changes.

- `SPARK_HOME` defaults to `~/.spark-harness`. Back up `native/` (sessions), `studio.sqlite` (local settings, team
  sign-in, grants and usage), `relay.sqlite` (local relay) and `desktop/` (window profile and cache) while stopped. Legacy `unregulated/` directories are preserved but no longer used or automatically reclaimed. The old custom UI is not auto-imported.
- `SPARK_WORKSPACE` seeds the first workspace. Use an existing absolute directory; the default is `workspace/` under the data directory.
- For a custom OpenAI-compatible endpoint, set both `SPARK_BASE_URL` (without `/chat/completions`) and
  `SPARK_MODEL`, plus `SPARK_API_KEY` if needed. Custom endpoints never inherit the DSH Go key.
  Restart after environment changes.
- Keys entered in Spark are kept in the local credential store under `native/`. Treat backups as private.
  Custom endpoint and model names live in `studio.sqlite`. Workbenches under the same OS account see the same
  DSH Go configuration by default. For separate accounts, supply per-process credentials or a custom endpoint.
- Use trusted HTTPS endpoints for remote relays, models and model discovery.
- Optionally set `SPARK_PERSONA` to supply a prompt at startup. Prompts saved in the former settings page are preserved but no longer applied. [Components](docs/credits.md).

## API

The package re-exports the native client and types, including `SparkHarness` and `HarnessClient`. See
[SDK and team examples](docs/api.md) for `spark-harness/protocol` and `spark-harness/team`.

## Contributing

Open an issue with reproduction steps or a focused pull request. Do not include keys or private chats.

- [Desktop UI extension](web/src/): `plugin.tsx` registers the native extension. The `brand/`, `friends/`, `settings/` and `usage/` folders group each feature with its styles.
- [Services and SDK](src/): `main.ts` starts the app. `studio/` runs the workbench, `relay/` handles team traffic, and `sdk/` and `shared/` provide the SDK and shared protocols.
- [Desktop and build scripts](scripts/workbench/): `desktop/` manages the window. Build scripts prepare the kernel and interface. The relay is packaged separately. Don’t edit generated files in `dist/`.

[Verify](.github/workflows/ci.yml) checks the merged commit only after a PR merges. Opening or updating a PR, closing it without merging, or pushing a branch does not run checks. For changes to code or styles in `src/`, `web/src/`, `scripts/` or to workflows, update the relevant `tests/*.test.ts` or `tests/e2e/**/*.spec.ts` in the same PR. CI checks for test changes; reviewers check what they cover.

### Draft a GitHub release

After this workflow reaches the default branch, open **Actions → Draft Release → Run workflow**, select **main**, then run it. Other branches are rejected. It builds the selected commit into an Apple silicon DMG and Windows x64 EXE, checks their SHA-256 files, and attaches all four files to a **Draft** release. It never publishes or deploys automatically.

The version comes from `package.json` and the tag is `vX.Y.Z`. Update the version before releasing again: existing tags or releases are not overwritten. This workflow uses the project’s existing full desktop build (`npm run dist`), including its bundled DSH runtime and dependencies; it is not a reduced native-only variant. macOS uses ad-hoc signing without notarization; Windows is unsigned. Review and publish the draft yourself when ready.

For project-wide changes run `npm run lint`, `npm run typecheck`, `npm run build` and `npm test` in order.
For browser checks, run `npx playwright install chromium` followed by `npm run test:e2e`.

## License

[MIT](LICENSE) © 2026 小洋
