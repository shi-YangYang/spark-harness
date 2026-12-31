# SDK · Team

Run `npm run build` first. Examples use ESM from this checkout. The SDK process is local;
never forward its JSON-RPC socket or personal session history to the relay.

先构建，在本仓库的 ESM 文件中使用以下示例。不要把本机 SDK 的 JSON-RPC 接口或个人会话历史开放给中转。

The desktop's Spark subscription forwards inference requests, including task context, through the relay to OpenCode. The relay does not store the inference bodies. Explicit SDK routes and personal keys remain separate.

桌面的「spark订阅」会经中转向 OpenCode 转发模型请求及所需上下文，中转不保存推理正文。显式 SDK 路由和个人密钥独立于「spark订阅」。

## Local workspace · 个人工作区

`openSparkHarness` returns a `SparkHarness` client using the supplied model route and `home`.
The example uses [OpenCode Go](https://opencode.ai/docs/console/go/) with an explicit key. Unlike the workbench, this low-level example does not import a desktop credential.
Use a **trusted** endpoint and an existing workspace. An invalid workspace is rejected before startup.
The key goes to the configured model endpoint. The personal process uses the bundled DSH 0.4.0-rc.2 core with Spark's built-in dsh-unregulated 1.6.1 patches, prompt and refusal retry. Callbacks handle only requests that this runtime emits.

`openSparkHarness` 返回的 `harness` 是 `SparkHarness` 实例，使用传入的模型配置和 `home`。
此处演示显式传递 OpenCode Go 密钥，桌面凭据的只读接入由工作台负责。
只连接可信模型，启动前会检查工作区目录是否存在。个人进程使用内置 DSH 0.4.0-rc.2，并默认加载 Spark 内置的 dsh-unregulated 1.6.1 补丁、提示词和拒绝重试；回调只处理内核实际发出的审批请求。

```js
import { join } from 'node:path'
import { homedir } from 'node:os'
import { openSparkHarness } from 'spark-harness'

const runtime = await openSparkHarness({
  home: join(homedir(), '.spark-example'),
  key: process.env.OPENCODE_GO_API_KEY,
  preferences: {
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    model: 'deepseek-v4.1-flash',
    workspace: process.cwd(),
    maxTokens: 8192, contextWindow: 131072, effort: '', vision: false,
    persona: '', personaEnabled: false,
  },
})
try {
  const session = runtime.harness.session()
  console.log(session.id, await session.getWorkingDirectory())
  const result = await session.run('Summarize this workspace.', {
    onNotification: event => console.log(event.method),
  })
  console.log(result.finishReason, result.finalResponse)
} finally {
  await runtime.close()
}
```

Use `runtime.harness.resumeSession(id)` to resume after a restart with the same home.
For native profiles and launch flags, the root also exports the entire
[client](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/sdk/client),
including `SparkHarness` (native subclass with Spark’s default core), `HarnessSession`, `HarnessClient`,
subscriptions, callbacks and typed errors. The original `DeepSeekHarness` and `HarnessClient` exports retain upstream defaults.
`new SparkHarness()` uses the built core and `$SPARK_HOME/sdk` (default: `~/.spark-harness/sdk`), not the parent process's `DSH_HOME`.
Use `dshHome` to reopen an existing profile or `dshBin` to select a specific executable. Protocol exports are available through
`spark-harness/protocol`. The installed lockfile version, not the latest documentation, defines the contract.

重启后以相同目录调用 `runtime.harness.resumeSession(id)` 恢复。包入口还原样导出完整的原生客户端、
会话、订阅、类型和错误。原名 `DeepSeekHarness` 和 `HarnessClient` 保留上游契约。
`new SparkHarness()` 默认使用已构建内核和 `$SPARK_HOME/sdk`（默认 `~/.spark-harness/sdk`），不读取父进程的 `DSH_HOME` 作为数据目录。
如要继续使用已有配置，请显式传入 `dshHome`；也可用 `dshBin` 指定可执行文件。
`spark-harness/protocol` 提供完整协议，具体接口以锁定版本为准。

Choose a project directory outside the bundled runtime. Spark rejects protected workspaces (`invalid_workspace`) and checks the targets of local file tools at execution. This policy belongs to the built-in Spark runtime, not arbitrary external SDK backends. It does not isolate processes.

工作区请选择内置运行时之外的项目目录。Spark 会拒绝受保护的目录（`invalid_workspace`），并在执行本机文件工具时检查目标。此规则属于 Spark 自带内核，不代表外部 SDK 后端有同样的限制，也不提供进程隔离。

The default Spark SDK also asks the model to refuse shell access to Spark's own program files. This is a system instruction, not a command filter.

默认 Spark SDK 还通过系统指令要求模型拒绝用终端读写 Spark 自身的程序文件。该指令不是命令过滤器。

## Chat with a friend's Agent · 与好友的 Agent 聊天

Add Bob as a friend, then request access to his Agent. Bob reviews the risks on **his computer** and can approve or decline.
He can also grant access directly in chat settings.
This only grants you access to his Agent. Each `ask` goes to his DSH as written, with your authenticated handle supplied separately.
Follow-ups use a session specific to this friendship and grant. Bob's Agent can read or change his workspace under local policy.
He pays for model use. Replies may include data the Agent reads. The relay stores messages and replies without end-to-end encryption.

先成为好友，再申请使用 Bob 的 Agent。Bob 在**他的电脑**上查看风险后决定是否允许，也可在聊天设置里主动开启。这只允许你使用他的 Agent。
每条 `ask` 的正文原样交给他的 DSH，另附经过认证的发件账号。同一好友在本次授权下可接着上次的对话追问。
Bob 的 Agent 可按本机策略读写工作区，模型费用由他承担，回复可能含读取的资料。中转保存消息和回复，不提供端到端加密。

```js
import { randomUUID } from 'node:crypto'
import { TeamClient } from 'spark-harness/team'

const url = process.env.SPARK_RELAY_URL ?? 'http://127.0.0.1:6667'
const { token } = await new TeamClient(url).login({
  handle: process.env.TEAM_ACCOUNT,
  password: process.env.TEAM_PASSWORD,
})
const team = new TeamClient(url, token)
try {
  const { friends } = await team.snapshot({ agentAccess: true })
  const bob = friends.find(f => f.handle === 'bob')
  if (!bob) throw new Error('Add bob first')
  const { handle: peer, friendshipId, agentAccess: access } = bob
  if (access?.onThisDevice === undefined || access.canAskRevision === undefined) {
    throw new Error('Upgrade the relay first')
  }
  if (!access.canAsk) throw new Error('Bob has not granted access to his Agent')
  const clientId = randomUUID()
  console.log('Reply lookup:', { peer, friendshipId, clientId })
  const task = await team.send({
    to: peer, friendshipId, kind: 'ask', clientId, taskRevision: access.canAskRevision,
    text: 'Translate “Good morning” into French.',
  })
  const result = await team.agentReply(peer, friendshipId, clientId)
  console.log(task.id, result.status)
  if (result.status === 'answered') console.log(result.text)
} finally {
  await team.logout()
}
```

The example checks once. If the reply is pending, sign in as the same sender later and call `agentReply` with the printed identifiers. Don't run the whole example again: a new `clientId` sends a new message.

示例只查收一次。若尚未收到回复，稍后用同一账号登录，用打印的三个标识调用 `agentReply`。不要重跑整个示例：新的 `clientId` 会发送新消息。

### Sending and results · 发送与查收

- Only `kind: 'ask'` and `kind: 'reply'` are accepted. Use `ask` for each new message, including follow-ups, with the current `friendshipId` and `taskRevision`. The relay checks the recipient's active grant. The workbench handles replies: only the authorized receiving login can send a `reply`, with `replyTo` set to the original message ID and no `taskRevision`. Each ask can have one reply.
- `team.send` confirms relay receipt, not execution. Save the original request before sending. For a retry of the same send, reuse its `clientId`, text, relationship and task version. On a version conflict, refresh the snapshot; don't submit the old draft under a new grant.
- `team.agentReply(peer, friendshipId, clientId, signal?)` checks your own task, even after a lost receipt. `pending` means no result yet, not that it's running. `answered` includes `text`; read it to learn the outcome. `revoked` means the unanswered task is no longer eligible. Check later with the same identifiers instead of sending a new task.

- 只接受 `kind: 'ask'` 和 `kind: 'reply'`。发消息和追问都用 `ask`，带上当前的 `friendshipId` 和 `taskRevision`，中转会核验收件人授予的权限。接收工作台只能用授权时的登录会话发送 `reply`，用 `replyTo` 关联原消息 ID，不传 `taskRevision`。每条 `ask` 只能回复一次。
- `team.send` 成功只表示中转已接收，不代表任务已执行。发送前保留原请求，重试同一次发送时沿用原 `clientId`、正文、好友关系和任务版本。版本冲突时刷新快照，不要把旧草稿套上新授权重发。
- 即使没收到发送回执，也可以用 `agentReply` 查收自己发出的任务。`pending` 只表示尚无结果，不代表正在执行；`answered` 的 `text` 是结果正文，是否成功需看内容；`revoked` 表示尚无结果的任务已失效。稍后用原标识再查，不要重新交办。

### Login and task access · 登录与授权

There is no public sign-up API. Create password accounts in the relay console, not in a client. For enterprise SSO use DingTalk in the desktop app. A team session is never an admin credential.

不提供公开注册接口。密码账号由中转管理面板创建；企业单点登录请用桌面端的钉钉入口。团队令牌没有管理权限。

`login({ handle, password })` returns `{ token, user }`. Each token identifies a separate login, even on the same machine. Use `await team.identity(signal)` for the current handle without fetching the directory. The updated relay renews active sessions on a rolling 30-day window. Revoked or expired sessions require a new login. Keep credentials out of browser bundles. The workbench stores a revocable token, not the password.
Use `team.snapshot({ agentAccess: true })` to request permissions. The two directions in `friend.agentAccess` are independent:

`login({ handle, password })` 返回 `{ token, user }`。即使在同一台电脑上，每次登录也有独立令牌。新版中转支持 `await team.identity(signal)` 单独获取当前账号，无须下载通讯录。活跃会话滚动续期 30 天；已撤销或过期的会话需要重新登录。不要把凭据打包到前端。工作台仅保存可撤销的登录令牌，不保存密码。
用 `team.snapshot({ agentAccess: true })` 查询授权。`friend.agentAccess` 的两个方向互不影响：

| Fields · 字段 | Meaning · 含义 |
| --- | --- |
| `canAsk`, `canAskRevision` | Their grant to you. Send this version as `taskRevision` with `friendshipId` on every `ask`. 对方是否允许你交办；发任务时用这个版本和关系 ID。 |
| `allowed`, `revision`, `onThisDevice` | Your grant to them, its version and whether it's bound to this login. 你是否允许对方交办、授权版本及是否绑定当前登录。 |

### Access requests · 访问申请

`team.snapshot({ agentAccess: true })` opts in with `X-Spark-Access-Request: 1` and `taskAccess=1`. An empty `friend.accessRequest` means supported but idle. If absent, keep using chat settings. A request is neither a message nor a grant.

`team.snapshot({ agentAccess: true })` 用 `X-Spark-Access-Request: 1` 和 `taskAccess=1` 协商。好友的 `accessRequest` 为 `{}` 表示支持且暂无申请，缺少该字段时仍用聊天设置。申请不是消息，也不是授权。

| Action · 操作 | SDK |
| --- | --- |
| Request when `canAsk` is false · 对方尚未允许时申请 | `team.accessRequest({ action: 'request', peer, friendshipId, revision: access.canAskRevision })` |
| Decline on your computer · 在我的电脑上拒绝 | `team.accessRequest({ action: 'decline', peer, friendshipId, revision: access.revision, requestId })` |
| Approve on your computer · 在我的电脑上允许 | `team.taskAccess(peer, friendshipId, true, access.revision, requestId)` |

Here `access` is `friend.agentAccess`. Only the recipient's desktop receives `requestId` in `accessRequest.incoming`. The sender sees `outgoing: 'pending' | 'declined'`; refresh after notifications and reconnects. Repeats don't notify twice. A decline blocks another request for this friendship and grant version. Never retry a stale approval without its ID.

`access` 指 `friend.agentAccess`。只有接收方电脑能从 `accessRequest.incoming` 取得待审的 `requestId`。发起方只看到 `outgoing` 为 `pending` 或 `declined`，收到通知或重连后刷新。重复申请不重复提醒；拒绝后，同一好友关系和授权版本不能再申请。审批过期时不要去掉申请标识重试。

`team.taskAccess(peer, friendshipId, allowed, revision, requestId?)` changes **only your side on the relay** and returns `{ revision, through }`.
It cannot grant local workspace consent. Enable access from the receiving workbench instead. Another login can revoke access, not take it over. Signing out revokes grants tied to that login.
Upgrade the relay first, then each workbench. A dual-channel relay can supply an Agent-only summary, but a mixed summary is never a fallback. Without versioned grants, don't send tasks. Existing Agent grants remain valid; old Q&A permissions don't count.

`team.taskAccess(peer, friendshipId, allowed, revision, requestId?)` **只修改你在中转上授予对方的权限**，返回 `{ revision, through }`，不能代替本机工作区同意。
请在接收任务的工作台开启授权。其他登录可以关闭，不能直接接管。退出登录会撤销绑定该登录的授权。
先升级中转，再升级各工作台。旧版双频道中转可提供独立的 Agent 摘要，SDK 不会退回混合摘要。中转不支持授权版本时不能交办。已有的有效 Agent 授权保留，旧版问答权限不能用于执行任务。

### Company directory · 企业团队

When `team.snapshot()` includes `teamRevision`, use `team.teamMembers({ q: '', page: 1, limit: 30 })` to find other enabled users who signed in to Spark through the same DingTalk company. Reload the open page when this version changes. If it's absent (password account or older relay), use the regular friend flow. Discovery grants neither friendship nor Agent access.

`team.snapshot()` 有 `teamRevision` 时，可用 `team.teamMembers({ q: '', page: 1, limit: 30 })` 查找同一钉钉企业里登录过 Spark、仍在启用的其他成员。版本变化时刷新当前页。密码账号和旧中转没有这个字段，仍可按账号添加好友。团队成员不会自动成为好友或获得 Agent 权限。

The SDK opts in with `X-Spark-Team-Directory: 1` on `GET /v1/snapshot`. `GET /v1/team-members` uses the current session only and returns `{ page, limit, total, items: [{ handle, displayName }] }`. Search by name or `@handle` (up to 64 characters); pages start at 1 and contain up to 100 members.

SDK 查询快照时通过请求头 `X-Spark-Team-Directory: 1` 获取版本。成员接口 `GET /v1/team-members` 只按当前会话确定企业，返回页码、每页数量、匹配总数及成员的账号和昵称。可按昵称或 `@账号` 搜索（`q` 最长 64 字符），页码从 1 开始，每页最多 100 人。

### Sync and history · 同步与历史

The relay and the desktop each use a per-connection SSE cursor. A heartbeat ahead of the last refresh invalidates the snapshot once. Unchanged heartbeats are idle. Upgrade both ends for this behavior. These numbers are not message IDs, acknowledgements or authorization.

中转和工作台各自按连接记录刷新序号。下一次心跳发现漏通知时补拉状态，序号不变时不查询历史。两端均升级后生效。序号不代表消息 ID、已读、执行或权限。

- `team.subscribe(onRefresh, onState?, onOfficial?)` returns an unsubscribe function. Refresh the snapshot and history after `onRefresh` and reconnects. `team.snapshot()` returns each friend's latest Agent message (`friend.last`, or `null`) and `friend.unread`. With `agentAccess: true`, the optional `friend.channels.agent` repeats the same summary.
- `onOfficial` signals a change to the Spark subscription, not a new message. If you display its status, call `team.officialStatus(signal)` after this event and on reconnect. The result is `{ available: boolean }`, not a model test. Older relays do not send this event.
- `onOfficial` 只通知「spark订阅」配置有变化，不含密钥。显示订阅状态时，在收到通知或重新连接后调用 `team.officialStatus(signal)`，无需刷新聊天记录。返回值表示是否已配置，不会调用模型。旧版中转不发送此通知。
- `team.history(peer, before?, limit?, friendshipId?, signal?, channel?)` returns `{ messages, hasMore }`, oldest first within each page. Omit `before` for the latest page; pass its first ID to load older messages.
- `team.read(peer, through, friendshipId?, channel?)` marks messages as read through an Agent message ID. Both `history` and `read` default to `'agent'`, the only valid channel. Keep the displayed relationship ID for both calls and `team.friend('remove', peer, friendshipId)`. If it changes, reopen the conversation.
- `team.pending(after = 0, limit = 100)` lists incoming tasks without a result under this login's active grants, oldest first. It doesn't report local execution status. Pass the last ID for the next page; restart at zero after a refresh. Unchanged pages can be revalidated without retransmitting the body.

- `team.subscribe` 返回取消订阅函数。收到通知或重连后刷新快照与历史。`team.snapshot()` 返回每位好友最近一条 Agent 对话消息 `friend.last`（无消息时为 `null`）和未读数 `friend.unread`。传 `agentAccess: true` 时，可选字段 `friend.channels.agent` 提供相同摘要。
- `team.history` 返回 `{ messages, hasMore }`，页内从旧到新排列。省略 `before` 取最新一页，传本页首条 ID 向前翻页。
- `team.read` 标记截至 `through` 的消息已读，须传本对话的 Agent 消息 ID。`history` 和 `read` 默认且只支持 `'agent'`。两者及删除好友时都传当前所见的 `friendshipId`，关系变化后重新打开会话。
- `team.pending` 只列出当前登录获授权接收、尚无结果的任务，由旧到新排列，不代表本机执行状态。下一页传上页末条 ID，刷新后从 0 开始。未变化的页可只校验，不重复传输正文。

The SDK and updated relay reject `channel: 'chat'` and `kind: 'text'`. Existing direct messages stay in storage, never appear in Agent history or unread counts, and are never submitted to a model.

SDK 和新版中转拒绝 `channel: 'chat'` 和 `kind: 'text'`。旧私信留在原存储，不进入 Agent 历史或未读统计，也不会发给模型。

## Optional offline fixture · 可选的离线测试

Use a local, keyless Chat Completions server on loopback. The example submits a task directly to the recipient's Agent and checks the result.
Omit `--direct` to let the sender's model draft the question instead. Both use temporary profiles.

准备一个仅监听回环地址、无需密钥的兼容模型服务。以下命令直接交办任务并检查结果；去掉 `--direct`
会让发送方模型先拟题，验证两端消息传递，不对拟题质量评分。测试使用临时目录。

```sh
SPARK_BASE_URL=http://127.0.0.1:8080/v1 SPARK_MODEL=fixture node tests/local-model.ts --direct
```
