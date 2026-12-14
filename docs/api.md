# SDK · Team

Run `npm run build` first. Examples use ESM from this checkout. The SDK process is local;
never forward its JSON-RPC socket or personal session history to the relay.

先构建，在本仓库的 ESM 文件中使用以下示例。工作台使用本机 SDK，不向中转公开个人会话、凭据或工具接口。

## Local workspace · 个人工作区

`openSparkHarness` returns a `SparkHarness` client using the supplied model route and `home`.
The example uses [OpenCode Go](https://opencode.ai/docs/console/go/) with an explicit key. Unlike the workbench, this low-level example does not import a desktop credential.
Use a **trusted** endpoint and an existing workspace. An invalid workspace is rejected before startup.
The key goes to the configured model endpoint. The personal process uses Spark’s built-in core and its approval/sandbox defaults. Callbacks handle only requests that this runtime emits.

`openSparkHarness` 返回的 `harness` 是 `SparkHarness` 实例，使用传入的模型配置和 `home`。
此处演示显式传递 OpenCode Go 密钥，桌面凭据的只读接入由工作台负责。
只连接可信模型，启动前会检查工作区目录是否存在。个人进程使用 Spark 默认内核及其审批/沙箱设置；回调只处理内核实际发出的审批请求。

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

## Message a friend · 给好友发消息

Add each other in the workbench first. A `text` message goes to the person in `chat` and never calls a model.
An `ask` in `agent` sends a task directly to the recipient's Spark. For this example, Bob must enable
**Allow full access to my Agent** for you on his receiving workbench. His model and tools can read or change his workspace under local policy.
He pays for model use. The final text result may include data read during the task.

先在工作台成为好友。`text` 是 `chat` 频道的私信，不调用模型。`ask` 是 `agent` 频道的任务，直接交给收件人的 Spark。
运行示例前，Bob 需在接收任务的工作台为你开启「允许对方完全访问我的 Agent」。他的 Agent 可按本机策略用自己的模型和工具读写工作区。
模型费用由他承担，最终文字结果可能包含任务读取的资料。

```js
import { randomUUID } from 'node:crypto'
import { TeamClient } from 'spark-harness/team'

const url = process.env.SPARK_RELAY_URL ?? 'http://127.0.0.1:4311'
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
  if (!bob.channels || access?.onThisDevice === undefined || access.canAskRevision === undefined) {
    throw new Error('Upgrade the relay first')
  }
  if (!access.canAsk) throw new Error('Bob has not granted task access')
  const clientId = randomUUID()
  const task = await team.send({
    to: peer, friendshipId, kind: 'ask', clientId, taskRevision: access.canAskRevision,
    text: 'Translate “Good morning” into French.',
  })
  const result = await team.agentReply(peer, friendshipId, clientId)
  console.log(task.id, result.status)
  const page = await team.history(peer, undefined, 50, friendshipId, undefined, 'agent')
  console.log(page.messages.some(m => m.kind === 'reply' && m.replyTo === task.id))
} finally {
  await team.logout()
}
```

For a direct message, use `team.send({ to: peer, friendshipId, kind: 'text', clientId: randomUUID(), text: 'Hi!' })`.
No task grant or version is needed. Never silently substitute a direct message for a rejected task.

私信用上面的 `text` 写法，无需任务授权或版本号。任务被拒时，不要改成私信自动发送。

### Sending and results · 发送与查收

- `team.send` confirms relay receipt, not execution. Save the original request before sending. For a retry of the same send, reuse its `clientId`, text, relationship and task version. On a version conflict, refresh the snapshot; don't submit the old draft under a new grant.
- `team.agentReply(peer, friendshipId, clientId, signal?)` checks your own task, even after a lost receipt. `pending` means no result yet, not that it's running. `answered` includes `text`; read it to learn the outcome. `revoked` means the unanswered task is no longer eligible. Check later with the same identifiers instead of sending a new task.

- `team.send` 成功只表示中转已接收，不代表任务已执行。发送前保留原请求，重试同一次发送时沿用原 `clientId`、正文、好友关系和任务版本。版本冲突时刷新快照，不要把旧草稿套上新授权重发。
- 即使没收到发送回执，也可以用 `agentReply` 查收自己发出的任务。`pending` 只表示尚无结果，不代表正在执行；`answered` 的 `text` 是结果正文，是否成功需看内容；`revoked` 表示尚无结果的任务已失效。稍后用原标识再查，不要重新交办。

### Login and task access · 登录与授权

`login({ handle, password })` returns `{ token, user }`. Each token identifies a separate login, even on the same machine. Keep credentials out of browser bundles. The workbench stores a revocable token, not the password.
Use `team.snapshot({ agentAccess: true })` to request permissions and channel summaries. The two directions in `friend.agentAccess` are independent:

`login({ handle, password })` 返回 `{ token, user }`。即使在同一台电脑上，每次登录也有独立令牌。不要把凭据打包到前端。工作台仅保存可撤销的登录令牌，不保存密码。
用 `team.snapshot({ agentAccess: true })` 获取授权和频道摘要。`friend.agentAccess` 的两个方向互不影响：

| Fields · 字段 | Meaning · 含义 |
| --- | --- |
| `canAsk`, `canAskRevision` | Their grant to you. Send this version as `taskRevision` with `friendshipId` on every `ask`. 对方是否允许你交办；发任务时用这个版本和关系 ID。 |
| `allowed`, `revision`, `onThisDevice` | Your grant to them, its version and whether it's bound to this login. 你是否允许对方交办、授权版本及是否绑定当前登录。 |

`team.taskAccess(peer, friendshipId, allowed, revision)` changes **only your side on the relay** and returns `{ revision, through }`.
It cannot grant local workspace consent. Enable access from the receiving workbench instead. Another login can revoke access, not take it over. Signing out revokes grants tied to that login.
Upgrade the relay before the workbenches. Legacy question permissions can't authorize tasks.

`team.taskAccess(peer, friendshipId, allowed, revision)` **只修改你在中转上授予对方的权限**，返回 `{ revision, through }`，不能代替本机工作区同意。
请在接收任务的工作台开启授权。其他登录可以关闭，不能直接接管。退出登录会撤销绑定该登录的授权。先升级中转再升级工作台，旧提问权限不能用于执行任务。

### Sync and history · 同步与历史

- `team.subscribe(onRefresh, onState?)` returns an unsubscribe function. Refresh the snapshot and history after notifications and reconnects. Each of `friend.channels.chat` and `friend.channels.agent` has its own `last` and `unread`.
- `team.history(peer, before?, limit?, friendshipId?, signal?, channel?)` returns `{ messages, hasMore }`, oldest first within each page. Omit `before` for the latest page; pass its first ID to load older messages.
- `team.read(peer, through, friendshipId?, channel?)` marks through a message ID in that channel. Pass `'chat'` or `'agent'` to both methods. Omitting the channel reads combined history or advances both read positions. Keep the displayed relationship ID for both calls and `team.friend('remove', peer, friendshipId)`. If it changes, reopen the conversation.
- `team.pending(after = 0, limit = 100)` lists incoming tasks without a result under this login's active grants, oldest first. It doesn't report local execution status. Pass the last ID for the next page; restart at zero after a refresh. Unchanged pages can be revalidated without retransmitting the body.

- `team.subscribe` 返回取消订阅函数。收到通知或重连后刷新快照与历史。两个频道分别提供最新消息 `last` 和未读数 `unread`。
- `team.history` 返回 `{ messages, hasMore }`，页内从旧到新排列。省略 `before` 取最新一页，传本页首条 ID 向前翻页。
- `team.read` 标记该频道中截至 `through` 的消息已读。查历史和标已读时都传 `'chat'` 或 `'agent'`，省略频道会查询合并历史或同时推进两个频道的已读位置。两者及删除好友时都传当前所见的 `friendshipId`，关系变化后重新打开会话。
- `team.pending` 只列出当前登录获授权接收、尚无结果的任务，由旧到新排列，不代表本机执行状态。下一页传上页末条 ID，刷新后从 0 开始。未变化的页可只校验，不重复传输正文。

## Optional offline fixture · 可选的离线测试

Use a local, keyless Chat Completions server on loopback. The example submits a task directly to the recipient's Agent and checks the result.
Omit `--direct` to let the sender's model draft the question instead. Both use temporary profiles.

准备一个仅监听回环地址、无需密钥的兼容模型服务。以下命令直接交办任务并检查结果；去掉 `--direct`
会让发送方模型先拟题，验证两端消息传递，不对拟题质量评分。测试使用临时目录。

```sh
SPARK_BASE_URL=http://127.0.0.1:8080/v1 SPARK_MODEL=fixture node tests/local-model.ts --direct
```
