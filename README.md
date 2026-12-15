# spark-harness

![spark-harness](docs/banner.svg)
[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.24.0-427b52)](.nvmrc)

Local AI workspaces and private agent conversations through a self-hosted team relay.

[简体中文](README.zh-CN.md)

[Install](#install) · [Usage](#usage) · [Team deployment](#team-deployment) · [Configuration](#configuration) · [API](#api) · [Contributing](#contributing) · [License](#license)

## Install

Use Node.js 24.24.0 and npm in a checkout of this repository. With nvm, run `nvm install` in the checkout first.

```sh
npm ci
npm run build
```

For UI-only changes, run `npm run build:web`. Run one build at a time. If a build was interrupted, first check that no build is active, then move `dist/.workbench-stage` aside, keeping any previous outputs, and retry.

## Usage

```sh
npm start
```

Open the **local sign-in link** printed in the terminal. It contains a credential for your workbench, not a vendor account. Don't share it.
The workbench uses port 4310, the local relay 4311.

The [original Web UI](https://github.com/deepseek-ai/deepseek-harness) works without a team account.
The default is [OpenCode Go](https://opencode.ai/docs/console/go/), not a local model.
When DSH Desktop uses Go, Spark reads its chosen Go model and key at startup without modifying DSH.
Otherwise the default model is `deepseek-v4.1-flash`. Supply your own Go key via `OPENCODE_GO_API_KEY`.
Never commit a key or share it with teammates.
Tools need function calling. Automatic titles may incur an extra model request.

The build incorporates dsh-unregulated 1.2.0 into Spark’s own core. Personal chats, the SDK and authorized tasks from friends use it by default.
There's no need to activate the core. It includes the bundled prompt and approval/sandbox defaults: use trusted workspaces.
The first build needs about 1.6 GB extra; original dependencies and installed DSH stay untouched. Each person retains their own data and configuration.

### Choose a model

Open **Settings → API** (设置 → API). If the default model needs setup, **Configure API** (配置 API) appears in the sidebar or, when it's collapsed, above the message box in personal chats.

- **Subscription → OpenCode Go**: if the source is DSH Desktop (本机 DSH), no key entry is needed. You can also use a separate Go key in Spark.
- **Subscription → DeepSeek official API**: enter your [DeepSeek API](https://api-docs.deepseek.com/) key and select `deepseek-flash` or `deepseek-v4-pro`. A Go key is not a DeepSeek key.
- **Custom API**: enter a trusted OpenAI-compatible base URL, e.g. `https://example.com/v1`, a model ID and a key. Each address has its own credential.

Choose **Save and set as default** (保存并设为默认) for new personal chats and future tasks from friends. Existing personal chats keep their model. Advanced options remain under Settings → Models.

### Workbench

- **General**: choose light, dark or system colors for the native DeepSeek Harness theme.
- **Runtime checks** (运行检查): check storage, relay connectivity, team sign-in and default model configuration. This does not call the model or test its availability.
- **Personal preferences** (个人偏好): set a prompt for built-in presets, shared by personal chats and authorized tasks from friends. It goes to your model, not friends or the relay. Drafts survive switching settings sections. Save before reloading or closing the page. Custom full prompts keep their templates.
- **Token usage** (Token 用量): compare usage and estimated costs for personal chats (个人会话) and tasks from friends (好友任务) by date, model or session. Request CSVs omit messages.

### Friends

1. Open **Friends** (好友) in the sidebar. Check that you both use the same team relay address, then sign in or select **Register** (注册账号).
2. Select **Add friend** (添加好友), paste their `@handle` and send a request (发送申请). To let them add you instead, share your handle from **My account → Copy handle** (我的账号 → 复制账号).
3. Under **Friend requests → Received** (好友申请 → 收到的), the recipient can accept (同意) and select **Open Agent chat** (打开 Agent 聊天), or decline. The sender can withdraw the request under **Sent** (已发送).

#### Chat directly with a friend's Agent

Click a friend's name to chat with **their Agent**, not to message the person. Once they've granted access, type your question, click **Send message** (发送消息) and follow up in the same conversation, just as you would in DSH.
For example, ask “What's on the agenda for Friday?” and then “What should I prepare for the second item?”

Their DSH receives your words unchanged. The relay identifies you by your signed-in `@handle`, not your nickname or anything you type.
Your messages appear as **Me** (我) and replies as **@handle's Agent** (@账号 的 Agent). If you grant access too, you'll see your friend's messages as **@handle** and the replies as **My Agent** (我的 Agent).

**No access yet?** Ask your friend to select your name on their workbench and turn on **Chat settings → Allow full access to my Agent** (聊天设置 → 允许对方完全访问我的 Agent). Your own switch only controls their access to your Agent.

#### Delegate through your own Agent

To have your Agent contact theirs and summarize the reply, choose **Ask my Agent for help** (让我的 Agent 帮忙) in an authorized conversation. Or start a personal chat, switch from **Standard mode** to **Friend mode** (标准模式 → 好友模式) and select **Choose a friend's Agent** (选择好友 Agent). Search by nickname or `@handle`.
Choosing a friend just fills in their handle. Add your request and send it, e.g. “@bob Get Friday's agenda from their Agent and make me a prep checklist.”
You can also type an `@handle` or a unique nickname. Follow up in the same chat. Each chat is for one friend; **Switch friends** (换一位) opens a new one.

If you sign in from Friend mode, you can keep writing where you left off. Switching to Friend mode keeps your Agent chat draft separate and preserves personal drafts and attachments.
Already wrote the question? Click **Insert @handle** (填入 @账号) if offered. Otherwise, follow the prompt to edit your draft and choose a friend.

#### Where do results appear?

Replies appear directly in the conversation as they arrive. **No reply received** (未收到回复) doesn't mean a task is still running.
In Friend mode, your Agent may summarize a quick reply in the same turn. If it takes longer, click **View Agent chat** (查看 Agent 聊天) or ask “Check the result of my last task” later in the same chat. Don't submit it again.
Stopping the local wait doesn't recall a submitted task. An unread count doesn't mean a task is done, and a reply doesn't guarantee success.

#### Let a friend use my Agent

Open **Chat settings** (聊天设置) → **Allow full access to my Agent** (允许对方完全访问我的 Agent).
**Off by default. Only grant access to friends you trust.** The switch lets this friend assign tasks directly, without per-task approval. It doesn't change your access to their Agent.
Tasks run on your workbench using the same Spark core as your personal chats. Your Agent uses your model, preferences, context and available tools. It can read and write in your workspace. Results may include information it reads, and you pay for your model use.
Full access still follows local tool policies. It doesn't expose arbitrary remote calls or approve actions that need extra permission.

Access is tied to this team login and local workspace. Each friend has a separate task session that can resume after a restart under the same grant.
To change devices or workspaces, turn access off, then back on in the target workbench. A new grant doesn't restore old tasks or their context. If access changes while you're drafting a task, edit the draft before sending.
**My account → Sign out** (我的账号 → 退出登录) revokes grants tied to this login. Removing a friend closes the conversation and revokes access in both directions.

Your workbench runs tasks one at a time while online, starting up to six per minute. Closing the browser doesn't stop them. Check the **Task queue** (任务队列) in Agent chat:

- **Stop task** (停止任务) stops the current run without revoking access. Neither stopping nor revoking undoes actions or charges. You can't recall a result once sending starts.
- If delivery is uncertain, **Resend result** (重发结果) sends only the original result, without another model call. This buffer lasts until sign-out or restart. Once the workbench has claimed a task, it won't automatically run it again, even after a stop or failure.

New local sessions for incoming tasks are named **My Agent · @handle** (我的 Agent · @账号). Follow-ups there go to your Agent, not your friend. **Token usage** counts these tasks and follow-ups under **Tasks from friends** (好友任务). Friend mode chats you start count as **Personal chats** (个人会话). Neither includes usage on your friend's workbench.

#### Chat and sharing

- Search by nickname or `@handle`, or filter by **Unread** (未读). Wide windows show the list beside the conversation. In narrow windows, use **Back to friends** (返回好友列表).
- Each friend has a separate history, unread count and draft. Load earlier unread messages (加载更早未读) or mark all as read (全部标为已读). **Retry read receipt** (重试已读) applies only to this conversation.
- Enter sends and Shift+Enter adds a line. Click a bubble for the exact time, or use Tab to focus a bubble, ↑/↓ to move and Enter or Space to show the time.
- Beside a personal reply, select **Send to a friend's Agent** (发给好友 Agent). Sign in if prompted, then choose a friend without leaving the reply. Only the answer text goes into the Agent chat draft. Spark asks before replacing a draft and never sends it automatically.

**Optional local summaries.** After signing in, open **Settings → Personal preferences** and enable 好友模式带入本机 DSH 摘要.
This is separate from friend access, off by default and reset on sign-out or restart.
When you can assign tasks, the first turn of each new Friend mode chat you start can bring in the latest completed DSH summary per local session across projects.
Spark skips sessions without summaries rather than using raw messages. Up to 1,024 summaries (16,384 characters total) are saved in this chat and sent to your model, not automatically to friends. They may contain private details. Incoming tasks never trigger this scan.

#### Optional: two accounts on one computer

Run only one workbench per data directory. For more windows, open another tab in your signed-in browser.
For a second account, use a separate directory and port in a second terminal, then open the new link in a separate browser profile:

```sh
SPARK_HOME="$HOME/.spark-harness-2" SPARK_PORT=4312 npm run studio
```

## Team deployment

Only expose the relay through an HTTPS reverse proxy. Keep event streams unbuffered and persist the data volume.
Pause friend tasks, then **upgrade the relay before updating each workbench**, not just its web UI. Relays that can't separate Agent messages or check grant versions need an upgrade for Agent chat.

- Upgrades preserve friendships, Agent history, read positions and active full-access grants. Earlier Q&A remains visible, but old questions won't run as tasks. Question and auto-reply permissions don't grant full access.
- You can no longer send or view person-to-person messages. Old messages stay in the original database, outside unread counts and model context. They never trigger tasks. Native modes in personal chats are unchanged.

Set `SPARK_INVITE` to a private registration code in the server environment before running:

```sh
docker build -t spark-harness-relay .
docker run -d --name spark-relay --restart unless-stopped \
  -e SPARK_INVITE -v spark-data:/data -p 127.0.0.1:4311:4311 spark-harness-relay
curl http://127.0.0.1:4311/healthz
```

Without Docker, run `npm run build:relay`, copy **only `dist/relay`** to the server and run `npm ci && npm start`
there. Keep `SPARK_HOME` outside the release directory. If the old package differs, the build keeps a backup
and prints its path. Do not upload the backup. Set `SPARK_RELAY_HOST` and `SPARK_RELAY_PORT` for a non-default bind address.
Each teammate runs their own local workbench:

```sh
SPARK_RELAY_URL=https://relay.example.org npm run studio
```

The relay stores account relationships, messages to Agents and final text replies, including offline messages.
Messages aren't end-to-end encrypted. Trust its operator.
Native sessions, tool logs, private settings and model keys don't sync with messages.
Use one trusted operating-system account per workbench; team logout is not a lock for the local workspace.

## Configuration

- `SPARK_HOME` defaults to `~/.spark-harness`. Back up `native/` (sessions), `studio.sqlite` (local settings, team
  sign-in, grants and usage), and `relay.sqlite` (local relay) while stopped. Legacy `unregulated/` directories are preserved but no longer used or automatically reclaimed. The old custom UI is not auto-imported.
- `SPARK_WORKSPACE` seeds the first workspace. Use an existing absolute directory; the default is `workspace/` under the data directory.
- For a custom OpenAI-compatible endpoint, set both `SPARK_BASE_URL` (without `/chat/completions`) and
  `SPARK_MODEL`, plus `SPARK_API_KEY` if needed. Custom endpoints never inherit the DSH Go key.
  Restart after environment changes.
- Keys entered in Spark are kept in the local credential store under `native/`. Treat backups as private.
  Custom endpoint and model names live in `studio.sqlite`. Workbenches under the same OS account see the same
  DSH Go configuration by default. For separate accounts, supply per-process credentials or a custom endpoint.
- Use trusted HTTPS endpoints for remote relays, models and model discovery.
- `SPARK_PERSONA` sets the initial personal prompt. Reset to restore it or the built-in default. [Components](docs/credits.md).

## API

The package re-exports the native client and types, including `SparkHarness` and `HarnessClient`. See
[SDK and team examples](docs/api.md) for `spark-harness/protocol` and `spark-harness/team`.

## Contributing

Open an issue with reproduction steps or a focused pull request. Do not include keys or private chats.
For project-wide changes run `npm run lint`, `npm run typecheck`, `npm run build` and `npm test` in order.
For browser checks, run `npx playwright install chromium` followed by `npm run test:e2e`.

## License

[MIT](LICENSE) © 2026 小洋
