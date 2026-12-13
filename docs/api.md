# SDK · Team

Run `npm run build` first. Examples use ESM from this checkout. The SDK process is local;
never forward its JSON-RPC socket or personal session history to the relay.

先构建，在本仓库的 ESM 文件中使用以下示例。工作台使用本机 SDK，不向中转公开个人会话、凭据或工具接口。

## Local workspace · 个人工作区

`openSparkHarness` selects the application's model route and private profile. Its returned
`harness` is the actual native client. Use a **trusted** endpoint and an existing workspace.
The key goes to the configured model endpoint. The personal process uses Spark’s built-in core and its approval/sandbox defaults. Callbacks handle only requests that this runtime emits.

`openSparkHarness` 选用独立的配置目录、模型和凭据。只连接可信模型，工作区必须存在。
返回的 `harness` 是原生实例。个人进程使用 Spark 默认内核及其审批/沙箱设置；回调只处理内核实际发出的审批请求。

```js
import { join } from 'node:path'
import { homedir } from 'node:os'
import { openSparkHarness } from 'spark-harness'

const runtime = await openSparkHarness({
  home: join(homedir(), '.spark-example'),
  key: process.env.SPARK_API_KEY,
  preferences: {
    baseUrl: process.env.SPARK_BASE_URL ?? 'http://127.0.0.1:11434/v1',
    model: process.env.SPARK_MODEL ?? 'qwen3:8b',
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
subscriptions, callbacks and typed errors. The original `DeepSeekHarness` and `HarnessClient` exports retain upstream defaults; `SparkHarness` defaults to the built core while respecting an explicit `dshBin`;
use the helper above for the application's defaults. Protocol exports are available through
`spark-harness/protocol`. The installed lockfile version, not the latest documentation, defines the contract.

重启后以相同目录调用 `runtime.harness.resumeSession(id)` 恢复。包入口还原样导出完整的原生客户端、
会话、订阅、类型和错误。`SparkHarness` 继承原生类，默认使用已构建内核，也支持显式 `dshBin`。原名 `DeepSeekHarness`/`HarnessClient` 保留上游契约；应用模型配置请用上面的工厂。
`spark-harness/protocol` 提供完整协议，具体接口以锁定版本为准。

## Message a friend · 给好友发消息

The two accounts must already be friends. Send `text` for a plain message, or `ask` to
request an assistant answer. Reuse the same client ID when retrying the same send.
Server acceptance does not mean the other assistant has answered. After recipient authorization, `ask` runs
in the recipient’s already-running Harness with their current default model, preset tools and personal preferences.
It is not a restricted friend SDK or a remote JSON-RPC connection. Only the selected message is forwarded.

先在工作台建立好友关系。`text` 为私信，`ask` 为助手请求。重试同一条消息时必须沿用同一个
`clientId`。授权后由收件方自己的运行中 Harness 执行，复用当前默认模型、预设能力及个人偏好，
不另建受限好友 SDK，也不开放远程 JSON-RPC。发送成功仅表示中转已接收，答复回到原会话的 `replyTo`。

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
  const friend = (await team.snapshot()).friends.find(f => f.handle === 'bob')
  if (!friend) throw new Error('Add bob first')
  const ask = await team.send({
    to: friend.handle, friendshipId: friend.friendshipId,
    clientId: randomUUID(), text: 'How do you say hello in French?', kind: 'ask',
  })
  console.log(ask.id)
} finally {
  await team.logout()
}
```

`team.subscribe(refresh, connectionChanged)` returns an unsubscribe function. Refresh the
snapshot and read `team.history(handle, before?, limit?, friendshipId?)` after invalidations or reconnection;
a reply has `kind === 'reply'` and `replyTo === ask.id`. Keep credentials out of browser bundles.
Pass the displayed friendship ID as the last argument to history, `team.read(handle, through, friendshipId)`
and `team.friend('remove', handle, friendshipId)`. If the relationship changed, reopen it from the latest snapshot;
do not retry without the ID. Older calls without the ID act on the current relationship.
The local workbench saves a revocable session token in its private database, not your password.

`team.subscribe` 返回取消订阅函数。通知和重连后重新取快照与历史，可用
`team.history(handle, before?, limit?, friendshipId?)` 向前翻页。不要把团队凭据写入前端源码。
历史、`team.read(handle, through, friendshipId)` 和 `team.friend('remove', handle, friendshipId)` 的最后一个参数传入
界面上那段好友关系的 ID。关系已变化时请刷新快照并重新打开会话，不要去掉 ID 重试。旧调用未传 ID 时按当前关系处理。
本机工作台在私有数据库保存可撤销的会话令牌，不保存密码。

## Local model check · 本机模型验证

Use a local, keyless Chat Completions server on loopback. The first command tests a direct question;
omit `--direct` to let the sender's model draft it instead. Both use temporary profiles.

准备一个仅监听回环地址、无需密钥的兼容模型服务。以下命令验证直达问答；去掉 `--direct`
会让发送方模型先拟题，验证两端消息传递，不对拟题质量评分。测试使用临时目录。

```sh
SPARK_BASE_URL=http://127.0.0.1:11434/v1 SPARK_MODEL=qwen3:8b node tests/local-model.ts --direct
```
