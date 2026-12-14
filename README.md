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

Run only one workbench per data directory. You can open more tabs in your signed-in browser.
For two users on one computer, choose a separate directory and port in a second terminal, then open its link in a separate browser profile:

```sh
SPARK_HOME="$HOME/.spark-harness-2" SPARK_PORT=4312 npm run studio
```

Open **Friends** (好友) in the sidebar. Check the relay address in the dialog before signing in or choosing **Register** (注册账号).
Choose **Add friend** (添加好友) and enter their handle to send a request.
In **Friend requests** (好友申请), accept or decline incoming requests under **Received** (收到的) or withdraw yours under **Sent** (已发送).
Search by nickname or `@handle`, or filter by **Unread** (未读). On wide screens the list stays beside the conversation.
On narrow screens use **Back to friends** (返回好友列表) to switch contacts.

Select a friend. The two tabs at the top have separate histories, unread counts and drafts:

- **Chat** (聊天, default): send a private message to the person. The team server stores and syncs it. Even a message phrased as a command won't call a model.
- **Agent chat** (Agent 聊天): once your friend grants access, enter a task and choose **Send task** (发送任务). It goes directly to their Agent without another prompt. Results appear here; select the quote beside a result to see the original task. Sending a task doesn't mean it succeeded.

In the message box, Enter sends and Shift+Enter adds a line. Tap a bubble for the exact time, or use Tab to focus a bubble, ↑/↓ to move and Enter or Space to show the time.
Load earlier unread messages (加载更早未读) or mark all as read (全部标为已读). 重试已读 retries only the current tab’s read receipt.
To forward a personal assistant answer, select **Send to a friend's Agent** (发给好友 Agent) and choose a friend. Only the answer text goes into their Agent chat draft. Nothing is sent automatically.

#### Let a friend use my Agent

Open **Chat settings** (聊天设置) → **Allow full access to my Agent** (允许对方完全访问我的 Agent).
**Off by default. Only grant access to friends you trust.** The switch lets this friend assign tasks directly, without per-task approval. It doesn't change your access to their Agent.
Your Agent uses your model, preferences, context and available tools. It can read and write in your workspace. Results may include information it reads, and you pay for your model use.
Full access still follows local tool policies. It doesn't expose arbitrary remote calls or approve actions that need extra permission.

Access is tied to this team login and local workspace. Each friend has a separate task session that can resume after a restart under the same grant.
To change devices or workspaces, turn access off, then back on in the target workbench. A new grant doesn't restore old tasks or their context. If access changes while you're drafting a task, edit the draft before sending.
**My account → Sign out** (我的账号 → 退出登录) revokes grants tied to this login. Removing a friend closes the conversation and revokes access in both directions.

The receiving workbench runs tasks one at a time while online, starting up to six per minute. Closing the browser doesn't stop them. Check the **Task queue** (任务队列) in Agent chat:

- **Stop task** (停止任务) stops the current run without revoking access. Neither stopping nor revoking undoes actions or charges. You can't recall a result once sending starts.
- If delivery is uncertain, **Resend result** (重发结果) sends only the original result, without another model call. This buffer lasts until sign-out or restart. Once the workbench has claimed a task, it won't automatically run it again, even after a stop or failure.

#### Delegate through your own Agent

In a new personal chat, open the **Standard mode** (标准模式) menu and choose **Friend mode** (好友模式). Try:

- “Which friends let me assign tasks to their Agents?”
- “@bob please summarize notes.txt in your workspace.”
- “Check the result of my last task.”

Name one `@handle` or unique nickname on your first task. Your Agent sends it directly. Follow up in the same chat, or start a new one to contact someone else. If there's no result yet, check later rather than submitting again.

**Optional local summaries.** After signing in, open **Settings → Personal preferences** and enable 好友模式带入本机 DSH 摘要.
This is separate from friend access, off by default and reset on sign-out or restart.
When you can assign tasks, the first turn of each new Friend mode chat you start can bring in the latest completed DSH summary per local session across projects.
Spark skips sessions without summaries rather than using raw messages. Up to 1,024 summaries (16,384 characters total) are saved in this chat and sent to your model, not automatically to friends. They may contain private details. Incoming tasks never trigger this scan.

## Team deployment

Only expose the relay through an HTTPS reverse proxy. Keep event streams unbuffered and persist the data volume.
Stop processing friend tasks, then **upgrade the relay before the workbenches**. Old relays don't support task grants or separate read receipts.
Existing friendships, direct messages and past questions and answers remain available. Old questions won't run as tasks. Previous question and auto-reply permissions don't carry over. Grant access per friend on the receiving workbench.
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

The relay stores account relationships, direct messages, tasks and final text results, including offline messages.
Messages aren't end-to-end encrypted. Trust its operator.
Personal chats and friend tasks share one Spark core. The recipient's workbench passes the sender's handle and task text to its own Agent without adding unrelated private chats.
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
