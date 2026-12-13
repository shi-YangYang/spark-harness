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

The two accounts must already be friends. Send `text` for a plain message, or `ask` to
request an assistant answer. Reuse the same client ID when retrying the same send.
Delivery to the relay isn't a reply. Once authorized, the recipient’s own Harness uses its current model
and personal preferences to answer. Both sides use the same Spark SDK. Chat access does not grant
access to the other person's tools, files, or desktop history.

先在工作台建立好友关系。`text` 为私信，`ask` 为助手请求。重试同一条消息时必须沿用同一个
`clientId`。收件方授权后，由其本机 Harness 使用当前模型和个人偏好答复。双方用同一个 Spark SDK。
聊天权限不开放远程工具、文件或对方的桌面历史。发送成功仅表示中转已接收。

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
  const friend = (await team.snapshot({ agentAccess: true })).friends.find(f => f.handle === 'bob')
  if (!friend) throw new Error('Add bob first')
  if (friend.agentAccess?.canAskRevision === undefined) throw new Error('Upgrade the relay first')
  if (!friend.agentAccess.canAsk) throw new Error('Bob has disabled agent chat')
  const clientId = randomUUID()
  const ask = await team.send({
    to: friend.handle, friendshipId: friend.friendshipId, askRevision: friend.agentAccess.canAskRevision,
    clientId, text: 'How do you say hello in French?', kind: 'ask',
  })
  const reply = await team.agentReply(friend.handle, friend.friendshipId, clientId)
  console.log(ask.id, reply.status)
} finally {
  await team.logout()
}
```

`agentReply` looks up your own question without returning unrelated messages. After a refresh, look up
the same `clientId` again for `pending`, `answered` (with `text`), or `revoked`. To stop incoming questions
from Bob, use `team.agentAccess(friend.handle, friend.friendshipId, false, friend.agentAccess.revision)`.
Refresh before re-enabling. This doesn't change your right to ask Bob or authorize automatic replies.
For a confirmed `ask`, send the `canAskRevision` you showed the sender as `askRevision`. Never retry
a version conflict without a fresh preview.

`agentReply` 只查本人发出的这条提问。刷新后用同一 `clientId` 查收：`pending` 等待答复，
`answered` 含答复 `text`，`revoked` 表示这条待答已失效。增强快照中的 `allowed` 是我允许对方提问，
`canAsk` 是对方允许我提问。调用 `team.agentAccess(handle, friendshipId, allowed, revision)` 修改前者。
预览的 `ask` 同时传关系 ID 与 `askRevision: friend.agentAccess.canAskRevision`，对方在确认期间
关闭又重开也会使旧确认失效。版本冲突时重新取快照并确认，不能删掉版本号自动重试。
恢复聊天不会恢复旧待答或授权自动答复。

`team.subscribe(refresh, connectionChanged)` returns an unsubscribe function. Refresh the
snapshot and read `team.history(handle, before?, limit?, friendshipId?, signal?)` after invalidations or reconnection;
a reply has `kind === 'reply'` and `replyTo === ask.id`. Keep credentials out of browser bundles.
Pass the displayed friendship ID to history, `team.read(handle, through, friendshipId)`
and `team.friend('remove', handle, friendshipId)`. If the relationship changed, reopen it from the latest snapshot;
do not retry without the ID. Older calls without the ID act on the current relationship.
The local workbench saves a revocable session token in its private database, not your password.
Use `team.pending(after, limit)` for unanswered requests, oldest first. Pass the last ID to fetch the next page.
After a notification, start again at zero: another device may have answered an older request. Unchanged pages can be revalidated without retransmitting their contents.

`team.subscribe` 返回取消订阅函数。通知和重连后重新取快照与历史，可用
`team.history(handle, before?, limit?, friendshipId?, signal?)` 向前翻页。不要把团队凭据写入前端源码。
查历史、`team.read(handle, through, friendshipId)` 和 `team.friend('remove', handle, friendshipId)` 时传入
界面上那段好友关系的 ID。关系已变化时请刷新快照并重新打开会话，不要去掉 ID 重试。旧调用未传 ID 时按当前关系处理。
本机工作台在私有数据库保存可撤销的会话令牌，不保存密码。
`team.pending(after, limit)` 按时间从早到晚列出待答提问，下一页传入上页最后一个 ID。
收到通知后从 0 开始刷新，避免遗漏其他设备已答复的旧问题。未变化的页可以只校验，不再传输正文。

## Optional offline fixture · 可选的离线测试

Use a local, keyless Chat Completions server on loopback. The first command tests a direct question;
omit `--direct` to let the sender's model draft it instead. Both use temporary profiles.

准备一个仅监听回环地址、无需密钥的兼容模型服务。以下命令验证直达问答；去掉 `--direct`
会让发送方模型先拟题，验证两端消息传递，不对拟题质量评分。测试使用临时目录。

```sh
SPARK_BASE_URL=http://127.0.0.1:8080/v1 SPARK_MODEL=fixture node tests/local-model.ts --direct
```
