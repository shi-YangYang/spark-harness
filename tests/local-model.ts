// Explicit, opt-in smoke test: two real local agents, one private relay, no desktop profile.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRelay } from '../src/relay/index.ts'
import { openSparkHarness } from '../src/sdk/index.ts'
import { startStudio } from '../src/studio/index.ts'
import { studioSettings } from '../src/studio/settings.ts'
import type { StudioApi } from '../src/shared/studio.ts'
import { adminPassword, createAccount } from './team-account.ts'

const baseUrl = URL.parse(process.env.SPARK_BASE_URL || '')
const model = process.env.SPARK_MODEL
if (!model || !baseUrl || !['127.0.0.1', '[::1]'].includes(baseUrl.hostname) ||
  baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
  throw new Error('请指定 SPARK_MODEL 和回环地址 SPARK_BASE_URL；只验证本机模型')
}

const root = mkdtempSync(join(tmpdir(), 'spark-model-check-'))
const server = createRelay({ database: ':memory:', adminPassword }).listen(0, '127.0.0.1')
await once(server, 'listening')
const relay = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
async function until(ok: () => Promise<unknown>) {
  const until = Date.now() + 180_000
  while (!await ok()) {
    if (Date.now() > until) throw new Error('本机模型验证超时')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

async function workspace(handle: string) {
  const home = join(root, handle)
  const env = { SPARK_BASE_URL: baseUrl!.href, SPARK_MODEL: model }
  const preferences = studioSettings(home, env)
  const studio = await startStudio({ home, relay, port: 0, env })
  const login = await fetch(studio.url, { redirect: 'manual' })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const origin = new URL(studio.url).origin
  async function rpc<K extends keyof StudioApi>(method: K, input: StudioApi[K][0]): Promise<StudioApi[K][1]> {
    const response = await fetch(origin + '/spark/' + method, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json', 'x-spark-client': '1' },
      body: JSON.stringify(input),
    })
    assert.equal(response.status, 200)
    return response.json() as Promise<StudioApi[K][1]>
  }
  async function signIn(displayName: string) {
    const password = randomUUID()
    await createAccount(relay, { handle, displayName, password })
    await rpc('login', { handle, password })
  }
  return { home, preferences, rpc, signIn, close: studio.close }
}

const a = await workspace('alice')
const b = await workspace('bob')
try {
  await Promise.all([a.signIn('Alice'), b.signIn('Bob')])
  await a.rpc('friend', { action: 'request', handle: 'bob' })
  await b.rpc('friend', { action: 'accept', handle: 'alice' })
  await until(async () => (await a.rpc('state', {})).team.snapshot?.friends.length && (await b.rpc('state', {})).team.snapshot?.friends.length)
  const friendshipId = (await a.rpc('state', {})).team.snapshot!.friends[0].friendshipId
  await b.rpc('taskAccess', { peer: 'alice', friendshipId, allowed: true, revision: 0 })
  await until(async () => (await a.rpc('state', {})).team.snapshot?.friends[0].agentAccess?.canAsk)
  const taskRevision = (await a.rpc('state', {})).team.snapshot!.friends[0].agentAccess!.canAskRevision!
  const direct = process.argv.includes('--direct')
  let question = '请回答地理问题：法国的首都是哪座城市？请只写城市名。'
  if (!direct) {
    const sender = await openSparkHarness({ home: a.home, preferences: a.preferences })
    try {
      const result = await sender.harness.run('只用中文问一个关于法国首都的问题。只输出问题本身，不回答，不使用工具。')
      assert.equal(result.finishReason, 'completed')
      question = result.finalResponse
    } finally {
      await sender.close()
    }
  }
  assert.ok(question.trim())
  const ask = await a.rpc('send', {
    peer: 'bob', friendshipId, kind: 'ask', taskRevision, text: question, clientId: randomUUID(),
  })
  await until(async () => (await a.rpc('state', {})).team.snapshot?.friends[0].last?.replyTo === ask.id || (await b.rpc('state', {})).team.failures[ask.id])
  assert.equal((await b.rpc('state', {})).team.failures[ask.id], undefined)
  const { messages } = await a.rpc('history', { peer: 'bob', friendshipId, channel: 'agent' })
  assert.equal(messages.length, 2)
  const reply = messages[1]
  assert.equal(reply.kind, 'reply')
  assert.equal(reply.from, 'bob')
  assert.equal(reply.to, 'alice')
  assert.equal(reply.replyTo, ask.id)
  assert.ok(reply.text.trim())
  assert.equal((await a.rpc('state', {})).team.pending.length, 0)
  console.log(JSON.stringify({
    model, question, reply: reply.text, messages: messages.length,
    bob: (await b.rpc('usage', { days: 0, channel: 'peer' })).totals,
  }))
  if (direct) assert.match(reply.text, /巴黎|Paris/i)
} finally {
  await Promise.all([a.close(), b.close()])
  await server[Symbol.asyncDispose]()
  rmSync(root, { recursive: true, force: true })
}
