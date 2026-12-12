// Explicit, opt-in smoke test: two real local agents, one private relay, no desktop profile.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createRelay } from '../src/relay/index.ts'
import { openSparkHarness } from '../src/sdk/index.ts'
import { peerResponder } from '../src/studio/responder.ts'
import { studioSettings } from '../src/studio/settings.ts'
import { UsageLedger } from '../src/plugins/usage.ts'
import { Social } from '../src/studio/social.ts'

const baseUrl = URL.parse(process.env.SPARK_BASE_URL || '')
const model = process.env.SPARK_MODEL
if (!model || !baseUrl || !['127.0.0.1', '[::1]'].includes(baseUrl.hostname) ||
  baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
  throw new Error('请指定 SPARK_MODEL 和回环地址 SPARK_BASE_URL；只验证本机模型')
}

const root = mkdtempSync(join(tmpdir(), 'spark-model-check-'))
const server = createRelay({ database: ':memory:' }).listen(0, '127.0.0.1')
await once(server, 'listening')
const relay = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
const changes = new EventEmitter()
const signal = AbortSignal.timeout(180_000)
async function until(ok: () => unknown) {
  while (!ok()) await once(changes, 'updated', { signal })
}

function workspace(handle: string) {
  const db = new DatabaseSync(':memory:')
  const notify = () => { changes.emit('updated') }
  const home = join(root, handle)
  const preferences = studioSettings(home, {
    SPARK_BASE_URL: baseUrl!.href, SPARK_MODEL: model,
  })
  const usage = new UsageLedger(db)
  const team = new Social({ db, relay, notify, respond: peerResponder(home, preferences, '', usage) })
  return {
    home, preferences, usage, team,
    async close() {
      await team.close()
      db.close()
    },
  }
}

const a = workspace('alice')
const b = workspace('bob')
try {
  await Promise.all([a.team.register({ handle: 'alice', displayName: 'Alice', password: randomUUID() }),
    b.team.register({ handle: 'bob', displayName: 'Bob', password: randomUUID() })])
  await a.team.friend({ action: 'request', handle: 'bob' })
  await b.team.friend({ action: 'accept', handle: 'alice' })
  await until(() => a.team.state().snapshot?.friends.length && b.team.state().snapshot?.friends.length)
  const friendshipId = a.team.state().snapshot!.friends[0].friendshipId
  await b.team.auto({ peer: 'alice', friendshipId, enabled: true })
  const direct = process.argv.includes('--direct')
  let question = '请回答地理问题：法国的首都是哪座城市？请只写城市名。'
  if (!direct) {
    const sender = await openSparkHarness({ home: a.home, preferences: a.preferences })
    try {
      const result = await sender.harness.run('只用中文问一个关于法国首都的问题。只输出问题本身，不回答，不使用工具。', {
        onNotification: a.usage.observe(model, 'personal'),
      })
      assert.equal(result.finishReason, 'completed')
      question = result.finalResponse
    } finally {
      await sender.close()
    }
  }
  assert.ok(question.trim())
  const ask = await a.team.send({ peer: 'bob', friendshipId, kind: 'ask', text: question, clientId: randomUUID() })
  await until(() => a.team.state().snapshot?.friends[0].last?.replyTo === ask.id || b.team.state().failures[ask.id])
  assert.equal(b.team.state().failures[ask.id], undefined)
  const { messages } = await a.team.history({ peer: 'bob', friendshipId })
  assert.equal(messages.length, 2)
  const reply = messages[1]
  assert.equal(reply.kind, 'reply')
  assert.equal(reply.from, 'bob')
  assert.equal(reply.to, 'alice')
  assert.equal(reply.replyTo, ask.id)
  assert.ok(reply.text.trim())
  assert.equal(a.team.state().pending.length, 0)
  console.log(JSON.stringify({
    model, question, reply: reply.text, messages: messages.length,
    alice: a.usage.report(0).totals, bob: b.usage.report(0).totals,
  }))
  if (direct) assert.match(reply.text, /巴黎|Paris/i)
} finally {
  await Promise.all([a.close(), b.close()])
  await server[Symbol.asyncDispose]()
  rmSync(root, { recursive: true, force: true })
}
