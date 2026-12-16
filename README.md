# spark-harness

![spark-harness](docs/banner.svg)
[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.24.0-427b52)](.nvmrc)

Local AI workspaces and private agent conversations through a self-hosted team relay.

[简体中文](README.zh-CN.md)

[Install](#install) · [Usage](#usage) · [Team deployment](#team-deployment) · [Configuration](#configuration) · [API](#api) · [Contributing](#contributing) · [License](#license)

## Install

Use Node.js 24.24.0 and npm at the repository root. With nvm, run `nvm install` once and `nvm use` in new terminals. Install dependencies on first use and after dependency changes:

```sh
npm ci
```

## Usage

### Local development

```sh
npm run dev
```

This runs the TypeScript source without a prior production build. Open the **local sign-in link** printed in the terminal. It contains a credential. Don't share it.
By default the workbench listens on port 4310 and the local relay on 4311. Set `SPARK_RELAY_URL` to start only the workbench. Press Ctrl+C to stop.

### Build and run

| Command | Purpose |
| --- | --- |
| `npm run build` | Build the workbench and SDK into `dist/` without starting services |
| `npm start` | Run the built version from this checkout without recompiling |
| `npm run build:web` | Update only the Web extension and icons |
| `npm run build:relay` | Package the [team relay](#team-deployment) separately. Ship only `dist/relay/` |

Run `npm run build` before using `npm run studio` or `npm run relay` separately. Run one build at a time.
If a build was interrupted, first check that no build is active, then move `dist/.workbench-stage` aside, keeping any previous outputs, and retry.

### Getting started

The [original Web UI](https://github.com/deepseek-ai/deepseek-harness) works without a team account.
The default is [OpenCode Go](https://opencode.ai/docs/console/go/), not a local model.
When DSH Desktop uses Go, Spark reads its chosen Go model and key at startup without modifying DSH.
Otherwise the default model is `deepseek-v4.1-flash`. Supply your own Go key via `OPENCODE_GO_API_KEY`.
Never commit a key or share it with teammates.
Tools need function calling. Automatic titles may incur an extra model request.

The build incorporates dsh-unregulated 1.2.0 into Spark’s own core. Personal chats, the SDK and authorized tasks from friends use it by default.
There's no need to activate the core. It includes the bundled prompt and approval/sandbox defaults: use trusted workspaces.
The first development launch or build prepares the core and needs about 1.6 GB extra. Original dependencies and installed DSH stay untouched. Each person retains their own data and configuration.

### Choose a model

Open **Settings → API** (设置 → API). If the default model needs setup, **Configure API** (配置 API) appears in the sidebar or, when it's collapsed, above the message box in personal chats.

- **Subscription → OpenCode Go**: if the source is DSH Desktop (本机 DSH), no key entry is needed. You can also use a separate Go key in Spark.
- **Subscription → DeepSeek official API**: enter your [DeepSeek API](https://api-docs.deepseek.com/) key and select `deepseek-flash` or `deepseek-v4-pro`. A Go key is not a DeepSeek key.
- **Custom API**: enter a trusted OpenAI-compatible base URL (e.g. `https://example.com/v1`), model ID and key. If you pasted a full URL ending in `/chat/completions`, select **Use base URL** (使用基础地址). Changing the address clears the key field. Check the address before re-entering your key.

Choose **Save and set as default** (保存并设为默认) for new personal chats and future tasks from friends. Existing personal chats keep their model. Advanced options remain under Settings → Models.

### Workbench

- **General**: choose light, dark or system colors for the native DeepSeek Harness theme.
- **Runtime checks** (运行检查): check storage, relay connectivity, team sign-in and default model configuration. If the model isn't configured, select **Configure API** (去配置 API). The check doesn't call the model or test its availability.
- **Personal preferences** (个人偏好): set a prompt for built-in presets, shared by personal chats and authorized tasks from friends. It goes to your model, not friends or the relay. Drafts survive switching settings sections. Save before reloading or closing the page. Custom full prompts keep their templates.
- **Token usage** (Token 用量): compare personal chats and tasks from friends. Sort by tokens, request count or estimated cost. Search for a model or session code, or click a request count to see that group’s requests. Use **Back to models** (返回模型列表) or **Back to sessions** (返回会话列表) to return to the same filters and row. Filtering affects only the details. The summary and CSV still cover the whole selected source and time range, without message content.

### Friends

1. Open **Friends** (好友) in the sidebar. Check that you both use the same team relay address, then sign in or select **Register** (注册账号).
2. Search for the full `@handle` and select **Add as friend** (添加为好友), or enter it under **Add friend** (添加好友). Check the handle and select **Send request** (发送申请). If a request already exists, open it here. To share your own handle, use **My account → Copy handle** (我的账号 → 复制账号).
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

If you sign in from Friend mode, you can keep writing where you left off. Switching to Friend mode keeps your Agent chat draft separate and preserves personal drafts and attachments.
Already wrote the question? Click **Insert @handle** (填入 @账号) if offered. Otherwise, follow the prompt to edit your draft and choose a friend.

#### Where do results appear?

Replies appear directly in the conversation as they arrive. **No reply received** (未收到回复) doesn't mean a task is still running.
In Friend mode, your Agent may summarize a quick reply in the same turn. If it takes longer, click **View Agent chat** (查看 Agent 聊天) or ask “Check the result of my last task” later in the same chat. Don't submit it again.
Stopping the local wait doesn't recall a submitted task. An unread count doesn't mean a task is done, and a reply doesn't guarantee success.

#### Let a friend use my Agent

Open **Chat settings** (聊天设置) → **Allow full access to my Agent** (允许对方完全访问我的 Agent). If the default model is missing on this device, choose **Configure API** (去配置 API). This does not change access.
**Off by default. Only grant access to friends you trust.** The switch lets this friend assign tasks directly, without per-task approval. It doesn't change your access to their Agent.
Tasks run on your workbench using the same Spark core as your personal chats. Your Agent uses your model, preferences, context and available tools. It can read and write in your workspace. Results may include information it reads, and you pay for your model use.
Full access still follows local tool policies. It doesn't expose arbitrary remote calls or approve actions that need extra permission.

Access is tied to this team login and local workspace. Each friend has a separate task session that can resume after a restart under the same grant.
Open **My account → Manage Agent access** (我的账号 → 管理 Agent 访问) to review grants and devices. To revoke access, open the friend’s **Chat settings** from that list and turn off the switch.
To change devices or workspaces, turn access off, then back on in the target workbench. A new grant doesn't restore old tasks or their context. If access changes while you're drafting a task, edit the draft before sending.
**My account → Sign out** (我的账号 → 退出登录) revokes grants tied to this login. Removing a friend closes the conversation and revokes access in both directions.

Your workbench runs tasks one at a time while online, starting up to six per minute. Closing the browser doesn't stop them. Check the **Task queue** (任务队列) in Agent chat:

- **Stop task** (停止任务) stops the current run without revoking access. Neither stopping nor revoking undoes actions or charges. You can't recall a result once sending starts.
- If delivery is uncertain, **Resend result** (重发结果) sends only the original result, without another model call. This buffer lasts until sign-out or restart. Once the workbench has claimed a task, it won't automatically run it again, even after a stop or failure.

New local sessions for incoming tasks are named **My Agent · @handle** (我的 Agent · @账号). Follow-ups there go to your Agent, not your friend. **Token usage** counts these tasks and follow-ups under **Tasks from friends** (好友任务). Friend mode chats you start count as **Personal chats** (个人会话). Neither includes usage on your friend's workbench.

#### Chat and sharing

- Search by nickname or partial handle. A full `@handle` that matches a friend shows only that person. Filter by **Unread** (未读). If a filter hides a friend, **Remove filter** (取消筛选) keeps your search. In narrow windows, use **Back to friends** (返回好友列表) to switch chats.
- When only some friends grant you access, select **Can delegate** (可委托) to show just those friends. Access does not mean their Agent is online.
- **Drafts** (草稿) shows unfinished, sending or unconfirmed messages without previewing draft text. If the editor is locked, use **Copy draft** (复制草稿). Drafts live in this tab only. Save any text you need before reloading, updating the client, removing a friend or signing out.
- **Unconfirmed** (发送未确认) means the receipt is missing. Use the retry arrow to try the same message without creating a duplicate. If you edit the text and send it, it counts as a new message.
- Each friend has a separate history and unread count. Load earlier unread messages (加载更早未读) or mark all as read (全部标为已读). **Retry read receipt** (重试已读) applies only to this conversation. Previously loaded messages in the open chat remain available offline. Missing history loads when the connection returns.
- Enter sends and Shift+Enter adds a line. Click a bubble for the exact time, or use Tab to focus a bubble, ↑/↓ to move and Enter or Space to show the time.
- Select **Search chat history** (搜索聊天记录) to search loaded messages. Turn on **Replies only** (仅搜答复) to search both Agents’ answers. Use Enter / Shift+Enter to move between matches, or **Search earlier** (查找更早) to load another page. Automatic read receipts pause while searching.
- If the newest page no longer overlaps the messages you’re reading after reconnecting, the chat keeps your place. Select **Jump to latest** (回到最新消息) to see new messages.
- Hover over a message and click **Copy message** (复制消息), or focus the bubble and press ⌘C / Ctrl+C. If you selected some text, the shortcut copies only your selection.
- Beside a personal reply, select **Send to a friend's Agent** (发给好友 Agent) and choose a friend. **Append to draft** (追加到草稿) keeps your question and adds the answer text in a new paragraph. You can also replace the draft. Review it before sending.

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

- [Web UI](web/src/): `plugin.tsx` registers the native extension. The `brand/`, `friends/`, `settings/` and `usage/` folders group each feature with its styles.
- [Services and SDK](src/): `main.ts` starts the app. `studio/` runs the workbench, `relay/` handles team traffic, and `sdk/` and `shared/` provide the SDK and shared protocols.
- [Workbench scripts](scripts/workbench/): development, production and Web builds. The relay is packaged separately. Don't edit generated files in `dist/`.

For project-wide changes run `npm run lint`, `npm run typecheck`, `npm run build` and `npm test` in order.
For browser checks, run `npx playwright install chromium` followed by `npm run test:e2e`.

## License

[MIT](LICENSE) © 2026 小洋
