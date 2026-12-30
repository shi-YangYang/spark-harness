import { strict as assert } from 'node:assert'
import { EventEmitter, once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createRelay } from '../src/relay/index.ts'
import { TeamClient, TeamError, accessUnsupported, type Message, type SendMessage } from '../src/shared/team.ts'
import { installFriendContext } from '../src/studio/friend-context.ts'
import { friendConversations, friendPresetId } from '../src/studio/friend-conversations.ts'
import type { Responder } from '../src/studio/responder.ts'
import { Social } from '../src/studio/social.ts'
import { adminPassword, createAccount, loginPhone, provision } from './team-account.ts'

const password = 'fixture-password'
const alice = { handle: 'alice', displayName: '阿莉', password }
const bob = { handle: 'bob', displayName: '鲍勃', password }

async function pair(t: TestContext, respond: Responder, ownerRespond: Responder = async () => '本机助手') {
  const server = createRelay({ database: ':memory:', adminPassword })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const relay = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const events = new EventEmitter()
  const notify = () => { events.emit('change') }
  async function until(condition: () => boolean) {
    const signal = AbortSignal.timeout(5000)
    while (!condition()) await once(events, 'change', { signal })
  }
  const aliceDb = new DatabaseSync(':memory:')
  const bobDb = new DatabaseSync(':memory:')
  const owner = new Social({ relay, db: aliceDb, notify, respond: ownerRespond })
  const open = () => new Social({ relay, db: bobDb, notify, respond })
  let peer = open()
  t.after(async () => {
    await Promise.all([owner.close(), peer.close()])
    await server[Symbol.asyncDispose]()
    aliceDb.close()
    bobDb.close()
  })
  await Promise.all([createAccount(relay, alice), createAccount(relay, bob)])
  await Promise.all([owner.login({ handle: alice.handle, password }), peer.login({ handle: bob.handle, password })])
  await owner.friend({ action: 'request', handle: bob.handle })
  await until(() => peer.state().snapshot?.incoming[0]?.handle === alice.handle)
  await peer.friend({ action: 'accept', handle: alice.handle })
  await until(() => owner.state().snapshot?.friends[0]?.handle === bob.handle)
  const friendshipId = peer.state().snapshot!.friends[0].friendshipId
  const toBob = { peer: 'bob', friendshipId }
  const toAlice = { peer: 'alice', friendshipId }
  let index = 0
  const send = (text: string) =>
    owner.send({ ...toBob, text, kind: 'ask', clientId: 'id-' + ++index,
      taskRevision: owner.state().snapshot!.friends[0].agentAccess!.canAskRevision })
  async function setAccess(recipient: Social, sender: Social, ref: typeof toAlice, allowed: boolean) {
    const current = () => recipient.state().snapshot!.friends.find(f => f.friendshipId === friendshipId)!.agentAccess!
    await recipient.taskAccess({ ...ref, allowed, revision: current().revision })
    await until(() => sender.state().snapshot?.friends.find(f => f.friendshipId === friendshipId)
      ?.agentAccess?.canAskRevision === current().revision)
  }
  const access = (allowed = true) => setAccess(peer, owner, toAlice, allowed)
  const ownerAccess = (allowed = true) => setAccess(owner, peer, toBob, allowed)
  const replied = async (replyTo: number) =>
    until(() => owner.state().snapshot?.friends[0].last?.replyTo === replyTo)
  return { owner, get peer() { return peer }, toAlice, toBob, until, send, replied, access, ownerAccess,
    restart() { peer = open() }, bobDb }
}

function ownerTurn(tools: ReturnType<typeof friendConversations>, text = '请 @alice 整理便签', sessionId = 'native') {
  return { turn: tools.begin(sessionId, text), signal: new AbortController().signal }
}

test('friend recipient: only the current owner and relationship resolve, without writes or relay requests', async t => {
  const p = await pair(t, async () => '不应触发')
  await p.peer.close()
  const { status } = restartWithManualStream(t, p)
  await p.until(() => p.peer.status === 'online')
  const { peer, bobDb, toAlice: { friendshipId } } = p
  const tools = friendConversations(bobDb, peer, id => id === 'incoming')
  tools.begin('draft', '请 @alice 整理便签')
  const bind = bobDb.prepare(`
    INSERT INTO local_friend_threads (sessionId, relay, owner, peer, friendshipId) VALUES (?, ?, ?, ?, ?)
  `)
  bind.run('bound', peer.relay, 'bob', 'alice', friendshipId)
  bind.run('incoming', peer.relay, 'bob', 'alice', friendshipId)
  bind.run('other-login', peer.relay, 'carol', 'alice', friendshipId)
  bind.run('other-relay', 'http://127.0.0.1:1', 'bob', 'alice', friendshipId)
  bind.run('old-relationship', peer.relay, 'bob', 'alice', 'old')
  bind.run('wrong-peer', peer.relay, 'bob', 'carol', friendshipId)

  const requests = t.mock.method(globalThis, 'fetch')
  const changes = bobDb.prepare('SELECT total_changes()')
  const before = changes.get()
  assert.deepEqual(tools.friendRecipient('empty'), { status: 'unbound' })
  assert.deepEqual(tools.friendRecipient('draft'), { status: 'unbound' })
  assert.deepEqual(tools.friendRecipient('bound'), { status: 'bound', friendshipId })
  for (const id of ['incoming', 'other-login', 'other-relay', 'old-relationship', 'wrong-peer']) {
    assert.deepEqual(tools.friendRecipient(id), { status: 'unavailable' })
  }
  assert.deepEqual(changes.get(), before)
  assert.equal(requests.mock.callCount(), 0)
  const owner = p.peer.ownerSignal
  status('offline')
  assert.equal(owner.aborted, false)
  assert.equal(p.peer.ownerSignal, owner)
  assert.throws(() => tools.friendRecipient('bound'), { code: 'offline' })
  status('expired')
  assert.equal(owner.aborted, true)
})

test('friend context: explicit opt-in belongs to this login and cancels on disable, cancellation, revoke or logout', async t => {
  const p = await pair(t, async () => '不应触发')
  const tools = friendConversations(p.bobDb, p.peer, id => id === 'peer')
  await p.until(() => p.peer.status === 'online')
  const choice = () => p.peer.state().friendSummaries!
  const toggle = (enabled: boolean, ifMatch = choice().revision) => p.peer.setFriendSummaries({ enabled, ifMatch })
  assert.throws(() => tools.begin('peer', '@alice'), { code: 'not_owner' })
  assert.equal(choice().enabled, false)
  toggle(true)
  assert.equal(tools.contextSignal(ownerTurn(tools)), undefined)
  await p.ownerAccess()
  const controller = new AbortController()
  const cancelled = tools.contextSignal({ ...ownerTurn(tools), signal: controller.signal })!
  assert.equal(cancelled.aborted, false)
  controller.abort()
  assert.equal(cancelled.aborted, true)
  const enabled = ownerTurn(tools)
  const reading = tools.contextSignal(enabled)!
  const old = choice().revision
  toggle(false)
  assert.equal(reading.aborted, true)
  assert.throws(() => toggle(true, old), { code: 'preferences_changed' })
  const disabled = ownerTurn(tools)
  toggle(true)
  assert.equal(tools.contextSignal(disabled), undefined)
  assert.equal(tools.contextSignal(enabled), undefined)
  const revoked = tools.contextSignal(ownerTurn(tools))!
  await p.ownerAccess(false)
  assert.equal(revoked.aborted, true)
  await p.ownerAccess()
  const previous = tools.contextSignal(ownerTurn(tools))!
  const priorLogin = choice().revision
  const priorOwner = p.peer.ownerSignal
  await p.peer.logout()
  assert.equal(priorOwner.aborted, true)
  const localOwner = p.peer.ownerSignal
  assert.equal(previous.aborted, true)
  assert.equal(p.peer.state().friendSummaries, null)
  await p.peer.login({ handle: bob.handle, password })
  assert.equal(localOwner.aborted, true)
  assert.equal(p.peer.ownerSignal.aborted, false)
  await p.until(() => p.peer.status === 'online')
  assert.equal(choice().enabled, false)
  assert.throws(() => toggle(true, priorLogin), { code: 'preferences_changed' })
  assert.equal(tools.contextSignal(ownerTurn(tools)), undefined)
  assert.equal(previous.aborted, true)
})

test('friend tools: a generating turn never borrows a later login, regrant or new permission', async t => {
  const p = await pair(t, async () => '不应触发')
  const tools = friendConversations(p.bobDb, p.peer, id => id === 'peer')
  const controller = new AbortController()
  const ready = () => p.until(() => p.peer.status === 'online' && !!p.peer.state().snapshot)
  await ready()
  const before = ownerTurn(tools)
  await p.ownerAccess()
  assert.equal((await tools.ask(before, '0', 'alice', '旧消息')).status, 'denied')
  const stale = ownerTurn(tools)
  await p.peer.logout()
  await p.peer.login({ handle: bob.handle, password })
  await ready()
  await assert.rejects(tools.ask(stale, 'a', 'alice', '登录过期'), { code: 'session_changed' })
  await assert.rejects(tools.reply(stale), { code: 'session_changed' })
  const current = ownerTurn(tools)
  assert.equal(tools.list(current).status, 'ok')
  await p.ownerAccess(false)
  assert.equal(current.turn.origin.accessSignal.aborted, true)
  await p.ownerAccess()
  await assert.rejects(tools.ask(current, 'b', 'alice', '授权已失效'), { code: 'agent_access_changed' })
  const stopped = { ...ownerTurn(tools), signal: controller.signal }
  controller.abort()
  await assert.rejects(tools.ask(stopped, 'c', 'alice', '已停止'), { name: 'AbortError' })
  assert.deepEqual((await p.owner.history(p.toBob)).messages, [])
})

test('friend context: fresh policy notices may precede an owner grant, but cold or returned claims cannot grant one', async t => {
  const p = await pair(t, async () => '不应触发')
  await p.ownerAccess()
  const tools = friendConversations(p.bobDb, p.peer, () => false)
  const begin = t.mock.method(tools, 'begin')
  const message = {
    id: 'first', source: { kind: 'user', rpcId: 'rpc-1' }, content: [{ type: 'text', text: '请 @alice 整理便签' }],
  }
  const policy = { id: 'policy', source: { kind: 'user-approval' } }
  type Input = typeof message | typeof policy
  function attach(nextTurn: Input[], beforeSwitch?: Input) {
    let preset = nextTurn.length ? friendPresetId : 'standard'
    let status = 'idle'
    const agent = { id: 'native', session: { id: 'native', header: {} }, get status() { return status },
      inbox: { nextTurn, nextStep: [] } } as unknown as Agent
    const events = Object.assign(new EventEmitter(), {
      agents: { get: () => agent }, agentPresets: { composedPreset: () => preset },
    })
    const sender = installFriendContext(events as unknown as Context, undefined, tools)
    events.emit('agent/created', { agent })
    const insert = (item: Input = message) => {
      nextTurn.push(item)
      events.emit('agent/inbox/inserted', { agent, message: item })
    }
    if (beforeSwitch) insert(beforeSwitch)
    preset = friendPresetId
    const claim = () => {
      status = 'running'
      const item = nextTurn.shift()!
      events.emit('agent/inbox/claimed', { agent, message: item, turn: 1 })
      return item
    }
    const step = async (beforeEnter?: (stop: AbortController) => Promise<void>) => {
      const stop = new AbortController()
      const messages = Array.from({ length: nextTurn.length }, claim)
      await events.listeners('agent/pre-step')[0]({ agent, messages, turn: 1, step: 1, signal: stop.signal }, async () => {
        await beforeEnter?.(stop)
        return { kind: 'enter', messages }
      })
    }
    return { insert, claim, step, idle() { status = 'idle'; events.emit('agent/status', { agent, status }) },
      scope: () => sender.scope(agent, new AbortController().signal) }
  }
  const live = attach([])
  live.insert()
  await live.step(async stop => {
    await p.ownerAccess(false)
    await p.ownerAccess()
    p.peer.setFriendSummaries({ enabled: true, ifMatch: p.peer.state().friendSummaries!.revision })
    stop.abort()
  })
  live.insert(structuredClone(message))
  live.idle()
  await live.step()
  assert.throws(live.scope, { code: 'not_owner' })
  // A resumed claim can fail during assembly, before the first pre-step callback.
  const cold = attach([message])
  cold.insert(structuredClone(cold.claim()))
  cold.idle()
  await cold.step()
  assert.throws(cold.scope, { code: 'not_owner' })
  cold.insert({ ...message, id: 'fresh', source: { kind: 'user', rpcId: 'rpc-2' } })
  await cold.step()
  assert.equal(tools.contextSignal(cold.scope())?.aborted, false)
  assert.deepEqual(begin.mock.calls.map(c => c.result?.origin.friends[0].agentAccess?.canAskRevision), [1, 3])

  const switched = attach([], policy)
  switched.insert()
  await switched.step()
  assert.equal(tools.list(switched.scope()).status, 'ok')
  const restored = attach([policy])
  restored.insert()
  await restored.step()
  assert.throws(restored.scope, { code: 'not_owner' })
  for (const inputs of [[], [policy, message], [message, { ...message, id: 'other' }],
    [{ id: 'foreign', source: { kind: 'spark-friend' } }, message],
    [{ ...message, source: { kind: 'user', rpcId: 'spark-mobile:test' } }]]) {
    const mixed = attach([], policy)
    for (const item of inputs) mixed.insert(item)
    await mixed.step()
    assert.throws(mixed.scope, { code: 'not_owner' })
  }
})

test('friend tools: only an owner-named recipient may receive a first task; do not guess namesakes or partial handles', async t => {
  const p = await pair(t, async () => '不应触发')
  await p.ownerAccess()
  const tools = friendConversations(p.bobDb, p.peer, () => false)
  assert.equal(ownerTurn(tools, '联系阿莉').turn.recipient, 'alice')
  assert.equal(ownerTurn(tools, '请帮我问一下好友阿莉的 Agent：什么时候开会？').turn.recipient, 'alice')
  assert.equal(ownerTurn(tools, '帮我问问阿莉会议室在哪').turn.recipient, 'alice')
  assert.equal(ownerTurn(tools, '请帮我联系好友阿莉的 Agent，问问预订的教室是几号。').turn.recipient, 'alice')
  assert.equal(ownerTurn(tools, '帮我委托阿莉整理清单').turn.recipient, 'alice')
  assert.equal(ownerTurn(tools, '帮我查找好友阿莉，问问教室是几号。').turn.recipient, 'alice')
  for (const prompt of ['他让我帮我问问阿莉会议室在哪', '帮我查找好友阿莉', '帮我写给阿莉的邮件',
    '帮我拟稿给阿莉', '帮我阿莉整理清单']) {
    assert.equal(ownerTurn(tools, prompt).turn.recipient, undefined, prompt)
  }
  assert.equal(ownerTurn(tools, '请 alice 整理清单').turn.recipient, 'alice')
  const { token } = await provision(p.peer.relay, { ...alice, handle: 'alice_plus' })
  await new TeamClient(p.peer.relay, token).friend('request', 'bob')
  await p.peer.friend({ action: 'accept', handle: 'alice_plus' })
  for (const prompt of ['列出好友', '通知阿莉', '帮我问一下好友阿莉的 Agent', '询问 @alice_plus', '询问 alice_plus', '交给 @alice 和 @alice_plus']) {
    const scope = ownerTurn(tools, prompt)
    assert.equal(tools.list(scope).status, 'ok')
    assert.equal((await tools.ask(scope, 'call', 'alice', '不应送达')).status, 'denied')
  }
  assert.equal(ownerTurn(tools, '请 @alice 整理清单').turn.recipient, 'alice')
  assert.deepEqual((await p.owner.history(p.toBob)).messages, [])
})

test('friend tools: a lookup does not bind a recipient; the owner can supply just the account after clarification', async t => {
  const p = await pair(t, async () => '不应触发')
  await p.ownerAccess()
  const send = t.mock.method(p.peer, 'send')
  const tools = friendConversations(p.bobDb, p.peer, () => false)
  const named = ownerTurn(tools, '请让阿莉的 Agent 帮个忙')
  assert.equal(named.turn.recipient, 'alice')
  assert.equal(tools.list(named).status, 'ok')
  const task = '项目预计周几交付？'
  const missing = await tools.ask(ownerTurn(tools, '让她告诉我' + task), 'miss', 'alice', task)
  assert.equal(missing.status, 'denied')
  assert.ok('message' in missing)
  assert.match(missing.message, /本人回复 @账号.*不用重写任务.*不要提议代填账号/)
  assert.deepEqual(tools.friendRecipient('native'), { status: 'unbound' })
  assert.equal(send.mock.callCount(), 0)
  assert.equal((await tools.ask(ownerTurn(tools, '@alice'), 'submit', 'alice', task)).status, 'answered')
  assert.equal(send.mock.callCount(), 1)
  assert.equal(send.mock.calls[0].arguments[0].text, task)
})

test('friend tools: a natural opening names one recipient and cannot redirect a bound conversation', async t => {
  const p = await pair(t, async () => '不应触发')
  await p.ownerAccess()
  const directory = p.peer.agentDirectory()
  const friends = [
    { ...directory.friends[0], displayName: '夏夏' },
    { ...directory.friends[0], handle: 'lin', displayName: '小林', friendshipId: crypto.randomUUID() },
  ]
  t.mock.method(p.peer, 'agentDirectory', () => ({ ...directory, friends }))
  const send = t.mock.method(p.peer, 'send')
  const tools = friendConversations(p.bobDb, p.peer, () => false)
  const ask = (prompt: string, handle = 'alice', sessionId?: string) =>
    tools.ask(ownerTurn(tools, prompt, sessionId), prompt, handle, '任务')
  const first = '你帮我问一下夏夏的 Agent，明天西廊准备的饮料够几个人？'
  const short = '请你帮我问下夏夏明天的到场时间。'
  const longer = '你帮我问一下夏夏姐的 Agent，明天几点？'
  assert.equal((await ask(first, 'lin')).status, 'denied')
  assert.equal((await ask(first)).status, 'answered')
  assert.equal((await ask(short, 'alice', 'another')).status, 'answered')
  assert.equal(ownerTurn(tools, '请你帮我问下夏夏，明天几点？').turn.recipient, 'alice')
  assert.equal(ownerTurn(tools, '问夏夏明天几点到，会带谁？').turn.recipient, 'alice')
  assert.equal(ownerTurn(tools, '能不能帮我问一下 @lin 明天几点到？').turn.recipient, 'lin')
  assert.equal(ownerTurn(tools, '先列出我的好友，再问 @lin 明天几点到？').turn.recipient, 'lin')
  assert.equal((await ask('解释这句话里的 @lin 是什么意思？', 'lin', 'body')).status, 'denied')
  for (const prompt of [longer, '你帮我问一下小林的 Agent，明天几点？', '请你帮我问下夏夏和小林明天几点？',
    '改问 @lin 明天几点到？', '改问小林明天几点到？', '换成 @lin 明天几点到？',
    '改问小张明天几点到？', '先问夏夏明天几点到，再问小张后天几点到？', '你帮我问一下夏夏姐，明天几点到？',
    '先问 @alice 明天几点到，再问 @lin 后天几点到？', '先问 @alice 明天几点到再问 @lin 后天几点到？',
    '先问夏夏明天几点到再问小林后天几点到？',
    '你帮我问一下小张，明天几点？', '你帮我问下小张明天几点到？',
    '你帮我问下夏夏和小张，明天几点？', '你帮我问下夏夏 和 小张，明天几点？',
    '麻烦你帮我问一下夏夏的 Agent 和小林的 Agent，明天几点？', '你帮我问一下陌生人的 Agent，明天几点？',
    '请你帮我问下夏夏和陌生人的 Agent，明天几点？']) {
    assert.equal((await ask(prompt)).status, 'denied', prompt)
    assert.equal((await ask(prompt, 'lin')).status, 'denied', prompt)
  }
  for (const prompt of ['请你夏夏明天几点？', '你帮我查找好友夏夏', '他说“你帮我问一下夏夏”',
    '你帮我问下夏夏通讯录.txt 的内容', '你帮我问下夏夏通讯录/文件的内容', '你帮我问一下“ @lin 明天到吗？”是什么意思？',
    '你帮我问下 lin.txt 的内容', '你帮我问一下 https://example.test/@lin']) {
    assert.equal(ownerTurn(tools, prompt).turn.recipient, undefined, prompt)
  }
  assert.equal(ownerTurn(tools, '你帮我问下夏夏，原文“ @lin 明天到吗？”是什么意思？').turn.recipient, 'alice')
  assert.equal(ownerTurn(tools, '问夏夏，原文“先查一下好友，再问 @lin 明天几点到？”是什么意思？').turn.recipient, 'alice')
  friends[1].displayName = '夏夏姐'
  assert.equal(ownerTurn(tools, longer).turn.recipient, 'lin')
  assert.equal((await ask(longer)).status, 'denied')
  friends[1].displayName = '下夏夏'
  assert.equal((await ask(short)).status, 'denied')
  friends[1].displayName = '夏夏'
  assert.equal((await ask(first)).status, 'denied')
  friends[1].displayName = '她'
  const followUps = ['再问她，饮料需要冷藏吗？', '再问她明天几点到？', '再问她明天几点到，会带谁？',
    '再问问几点见面。']
  for (const prompt of followUps) {
    assert.equal(ownerTurn(tools, prompt).turn.recipient, undefined)
    assert.equal((await ask(prompt)).status, 'answered')
  }
  friends[0].agentAccess = { ...friends[0].agentAccess!, canAsk: false }
  assert.deepEqual(await ask('再问一次集合地点。'), { status: 'denied', message: '对方未授权访问 Agent。' })
  assert.deepEqual(send.mock.calls.map(c => c.arguments[0].peer), Array(2 + followUps.length).fill('alice'))
})

test('friend tools: a filename, path, email, URL or body word cannot select the task recipient', async t => {
  const p = await pair(t, async () => '不应触发')
  await p.ownerAccess()
  const directory = p.peer.agentDirectory()
  const friends = [
    { ...directory.friends[0], handle: 'beta', displayName: '何知夏' },
    { ...directory.friends[0], handle: 'card', displayName: '小李', friendshipId: crypto.randomUUID() },
  ]
  t.mock.method(p.peer, 'agentDirectory', () => ({ ...directory, friends }))
  const send = t.mock.method(p.peer, 'send', async (_input: Parameters<Social['send']>[0]) => {
    throw new TeamError(503, 'unreachable', 'receipt lost')
  })
  const tools = friendConversations(p.bobDb, p.peer, () => false)
  const proposed = (prompt: string, handle: string, sessionId?: string) =>
    tools.ask(ownerTurn(tools, prompt, sessionId), prompt, handle, '任务')
  const addressed = [
    '麻烦@beta 检查访问 card 服务时遇到的问题。', '麻烦何知夏查找 card 这个单词的词义。',
    '请何知夏读取 /tmp/report(@card).txt 的内容。',
  ]
  // Use fresh threads: a previous binding must not be the reason the wrong proposal is rejected.
  for (const prompt of ['请说明访问 card 服务的步骤。', '查找 card 这个单词的词义。',
    '请读取 /tmp/report(@card).txt 的内容。', ...addressed]) {
    assert.equal((await proposed(prompt, 'card', prompt)).status, 'denied', prompt)
  }
  for (const prompt of addressed) await proposed(prompt, 'beta', prompt)
  assert.equal((await proposed('请何知夏核对 test@card.example 的资料', 'card')).status, 'denied')
  await proposed('请何知夏读取 card.txt', 'beta')
  await proposed('还有 card.txt 所在目录里的另一张色卡呢？', 'beta')
  const lookup = '先查一下好友，再问 @card 明天几点到？'
  assert.equal((await proposed(lookup, 'beta')).status, 'denied')
  assert.equal((await proposed(lookup, 'card', 'fresh')).status, 'unconfirmed')
  assert.deepEqual(send.mock.calls.map(c => c.arguments[0].peer), ['beta', 'beta', 'beta', 'beta', 'beta', 'card'])
  for (const body of ['card.txt', '/tmp/card/data', '/tmp/文件@card', 'C:\\card\\data', 'test@card.example',
    'https://example.test/@card', 'https://example.test/a,@card', '报告@card', '@card(1).txt', '@card.资料', '单词 card 的含义']) {
    assert.equal(ownerTurn(tools, '读取 ' + body).turn.recipient, undefined)
    assert.equal(ownerTurn(tools, '请何知夏读取 ' + body).turn.recipient, 'beta')
    assert.equal(ownerTurn(tools, '请 @beta 读取 ' + body).turn.recipient, 'beta')
  }
  for (const prompt of ['请何知夏和小李整理清单', '请何知夏和 @card 整理清单', '交给 @beta 和 card',
    '麻烦@beta和@card整理清单', '请何知夏、@card整理清单', '请 @beta，@card 整理清单', '@beta @card 整理清单', '@beta、@beta、@card']) {
    assert.equal(ownerTurn(tools, prompt).turn.recipient, null)
  }
  assert.equal(ownerTurn(tools, '先 list 再让 @beta 解释访问和 card 这个单词').turn.recipient, 'beta')
  friends[1].displayName = 'beta'
  assert.equal(ownerTurn(tools, '请 beta 整理清单').turn.recipient, null)
  assert.equal(ownerTurn(tools, '麻烦@beta整理清单').turn.recipient, 'beta')
})

test('friend tools: recover an uncertain send after restart without relaying it twice or leaking across sessions', async t => {
  const p = await pair(t, async () => '不应触发')
  await p.ownerAccess()
  const open = () => friendConversations(p.bobDb, p.peer, () => false)
  const dispatch = TeamClient.prototype.send
  let attempts = 0
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, message: SendMessage) {
    const receipt = await dispatch.call(this, message)
    if (message.kind !== 'ask') return receipt
    attempts++
    throw new TeamError(503, 'unreachable', 'receipt lost')
  })
  await p.until(() => p.peer.status === 'online')
  const text = '复用发送标识'
  const first = open()
  const original = ownerTurn(first)
  const result = await first.ask(original, 'call-1', 'alice', text)
  assert.equal(result.status, 'unconfirmed')
  assert.equal((await first.ask(original, 'new-id', 'alice', text)).status, 'denied')
  const { id } = (await p.owner.history(p.toBob)).messages[0]
  await p.peer.close()
  await p.until(() => p.owner.state().snapshot?.friends[0].last?.replyTo === id)
  p.restart()
  await p.until(() => p.peer.status === 'online' && !!p.peer.state().snapshot)
  const tools = open()
  const scope = ownerTurn(tools, '查收结果')
  const answered = { id, status: 'answered', text: '本机助手' }
  assert.deepEqual(await tools.reply(scope), answered)
  assert.deepEqual(await tools.reply(scope, id), answered)
  assert.deepEqual(await tools.ask(scope, 'call-1', 'alice', text), answered)
  assert.equal((await tools.ask(scope, 'call-2', 'alice', '工具回包试图转发')).status, 'denied')
  assert.equal(attempts, 1)
  assert.equal((await tools.reply(ownerTurn(tools, '查收结果', 'unrelated'), id)).status, 'denied')
  assert.equal((await tools.ask(ownerTurn(tools, '交给 @other'), 'call-2', 'other', text)).status, 'denied')
  assert.doesNotMatch(JSON.stringify(p.bobDb.prepare('SELECT * FROM local_friend_asks').all()), /复用发送标识|本机助手/)
  await p.peer.logout()
  await p.peer.login({ handle: alice.handle, password })
  await p.until(() => p.peer.status === 'online')
  await assert.rejects(tools.reply(scope, id), { code: 'session_changed' })
  await assert.rejects(tools.reply(ownerTurn(tools), id), { code: 'friendship_changed' })
})

test('friend tools: signing out during delivery preserves the receipt lookup for the original owner', async t => {
  const p = await pair(t, async () => '不应触发')
  await p.ownerAccess()
  const tools = friendConversations(p.bobDb, p.peer, () => false)
  const dispatch = TeamClient.prototype.send
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, message: SendMessage) {
    const sent = await dispatch.call(this, message)
    if (message.kind === 'ask') await p.peer.logout()
    return sent
  })
  await p.until(() => p.peer.status === 'online')
  const scope = ownerTurn(tools)
  assert.equal((await tools.ask(scope, 'a', 'alice', '已投递')).status, 'unconfirmed')
  assert.throws(() => ownerTurn(tools), { code: 'signed_out' })
  await assert.rejects(tools.reply(scope), { code: 'session_changed' })
  await p.peer.login({ handle: bob.handle, password })
  await p.until(() => p.peer.status === 'online')
  const { id } = (await p.owner.history(p.toBob)).messages[0]
  await p.until(() => p.owner.state().snapshot?.friends[0].last?.replyTo === id)
  assert.deepEqual(await tools.reply(ownerTurn(tools)), { id, status: 'answered', text: '本机助手' })
})

for (const hint of [true, false]) {
  const timing = hint ? 'immediately from an existing hint' : 'at the deadline after a later reply overtakes it'
  test('friend tools: a reply wakes one authoritative lookup ' + timing, async t => {
    const p = await pair(t, async () => '不应触发')
    await p.ownerAccess()
    await p.peer.close()
    const { client } = restartWithManualStream(t, p)
    await p.until(() => p.peer.status === 'online')
    const tools = friendConversations(p.bobDb, p.peer, () => false)
    const send = client.send.bind(client)
    t.mock.method(client, 'send', async (...args: Parameters<typeof send>) => {
      const receipt = await send(...args)
      await p.replied(receipt.id)
      if (!hint) {
        const next = await send({ ...args[0], text: '另一条提问', clientId: 'other' })
        await p.replied(next.id)
      }
      return receipt
    })
    const snapshot = client.snapshot.bind(client)
    t.mock.method(client, 'snapshot', async (...args: Parameters<typeof snapshot>) => {
      const state = await snapshot(...args)
      state.friends[0].last!.text = '不能用预览代替答复'
      return state
    })
    const lookup = t.mock.method(p.peer, 'agentReply')
    const signal = AbortSignal.timeout(hint ? 5000 : 10000)
    const result = await tools.ask({ ...ownerTurn(tools), signal }, 'a', 'alice', '委托一次')
    const [task] = (await p.owner.history(p.toBob)).messages
    assert.deepEqual(result, { id: task.id, status: 'answered', text: '本机助手' })
    assert.equal(lookup.mock.callCount(), 1)
    assert.deepEqual(lookup.mock.calls[0].arguments[0], { ...p.toAlice, clientId: task.clientId })
    const friend = p.peer.state().snapshot!.friends[0]
    assert.equal(friend.last?.kind, 'reply')
    assert.equal(friend.last?.replyTo === task.id, hint)
    assert.equal(friend.unread, hint ? 1 : 2)
  })
}

for (const change of ['logout', 'remove friend', 'revoke']) {
  test('friend tools: confirmed delivery stays sent after ' + change + ' before lookup', async t => {
    // Hold generation until the account or grant changes, even on a very fast relay.
    const gate = Promise.withResolvers<string>()
    const p = await pair(t, async () => '不应触发', () => gate.promise)
    await p.ownerAccess()
    const tools = friendConversations(p.bobDb, p.peer, () => false)
    const lookup = t.mock.method(p.peer, 'agentReply')
    const receipt = p.bobDb.prepare('SELECT questionId FROM local_friend_asks')
    await p.until(() => p.peer.status === 'online')
    const sending = tools.ask(ownerTurn(tools), 'a', 'alice', '已收到回执')
    let id: number
    try {
      id = await t.waitFor(() => {
        const value = receipt.get()?.questionId
        assert.ok(typeof value === 'number')
        return value
      })
      if (change === 'logout') await p.peer.logout()
      else if (change === 'revoke') await p.ownerAccess(false)
      else await p.peer.friend({ action: 'remove', handle: 'alice', friendshipId: p.toAlice.friendshipId })
    } finally { gate.resolve('本机助手') }
    const result = await sending
    assert.equal(result.status, 'sent')
    assert.ok('message' in result)
    assert.match(result.message, /只.*已提交到中转.*无法确认对方是否收到、已读或执行.*暂时无法核对是否有回复/)
    assert.doesNotMatch(result.message, /暂无回复/)
    assert.ok('id' in result && result.id === id)
    assert.equal('text' in result, false)
    assert.equal(lookup.mock.callCount(), 0)
    if (change === 'logout') {
      await p.peer.login({ handle: bob.handle, password })
      await p.until(() => p.peer.status === 'online')
      await p.until(() => p.owner.state().snapshot?.friends[0].last?.replyTo === id)
      assert.deepEqual(await tools.reply(ownerTurn(tools)), { id, status: 'answered', text: '本机助手' })
    } else if (change === 'revoke') {
      assert.deepEqual(await tools.reply(ownerTurn(tools)), { id, status: 'revoked' })
    } else {
      await p.owner.friend({ action: 'request', handle: 'bob' })
      await p.peer.friend({ action: 'accept', handle: 'alice' })
      const friendshipId = p.peer.state().snapshot!.friends[0].friendshipId
      await p.until(() => p.owner.state().snapshot?.friends[0]?.friendshipId === friendshipId)
      await p.owner.taskAccess({ peer: 'bob', friendshipId, allowed: true, revision: 0 })
      await p.until(() => !!p.peer.state().snapshot?.friends[0]?.agentAccess?.canAsk)
      await assert.rejects(tools.reply(ownerTurn(tools), id), { code: 'friendship_changed' })
      await assert.rejects(tools.ask(ownerTurn(tools), 'b', 'alice', '不应投递'), { code: 'friendship_changed' })
      assert.deepEqual((await p.owner.history({ peer: 'bob', friendshipId })).messages, [])
    }
  })
}

for (const issue of ['cancel', 'revoke', 'wrong id', 'timeout']) {
  test('friend tools: discard a result racing ' + issue + ' during lookup, keep the original receipt', async t => {
    const p = await pair(t, async () => '不应触发')
    await p.ownerAccess()
    const tools = friendConversations(p.bobDb, p.peer, () => false)
    const stop = new AbortController()
    const lookup = p.peer.agentReply.bind(p.peer)
    t.mock.method(p.peer, 'agentReply', async (...args: Parameters<typeof lookup>) => {
      const reply = await lookup(...args)
      if (issue === 'cancel') stop.abort()
      if (issue === 'revoke') await p.ownerAccess(false)
      if (issue === 'wrong id') return { ...reply, id: reply.id + 1 }
      if (issue === 'timeout') await once(args[1]!, 'abort')
      return reply
    }, { times: 1 })
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)])
    const sending = tools.ask({ ...ownerTurn(tools), signal }, 'a', 'alice', '只执行一次')
    if (issue === 'cancel') await assert.rejects(sending, { name: 'AbortError' })
    else {
      const result = await sending
      assert.equal(result.status, 'sent')
      assert.ok('message' in result && result.message.includes('稍后再查收'))
      assert.equal('text' in result, false)
    }
    const { messages } = await p.owner.history(p.toBob)
    assert.deepEqual(messages.map(m => m.kind), ['ask', 'reply'])
    assert.deepEqual(await tools.reply(ownerTurn(tools)), { id: messages[0].id, status: 'answered', text: '本机助手' })
  })
}

test('studio social: concurrent desktop and mobile reads share only the same in-flight receipt', async t => {
  const p = await pair(t, async () => '已确认')
  await p.access()
  const first = await p.send('集合时间？')
  await p.replied(first.id)
  const next = await p.send('集合地点？')
  await p.replied(next.id)
  const desktop = { ...p.toAlice, through: first.id }
  const mobile = { ...desktop, channel: 'agent' } as const
  const held = Promise.withResolvers<void>()
  t.mock.method(TeamClient.prototype, 'read', () => held.promise, { times: 1 })
  const failure = new TeamError(503, 'busy', '稍后重试')
  const attempts = [p.peer.read(desktop), p.peer.read(mobile)].map(read => assert.rejects(read, failure))
  // @ts-expect-error An unrelated removed channel cannot join a valid pending receipt.
  attempts.push(assert.rejects(p.peer.read({ ...desktop, channel: 'chat' }), { code: 'invalid_input' }))
  held.reject(failure)
  await Promise.all(attempts)
  assert.equal(p.peer.state().snapshot!.friends[0].unread, 2)

  const relay = t.mock.method(TeamClient.prototype, 'read')
  const retry = Promise.all([p.peer.read(mobile), p.peer.read(desktop), p.peer.read({ ...desktop, through: next.id })])
  assert.deepEqual(relay.mock.calls.map(call => call.arguments[1]), [first.id, next.id])
  await retry
  assert.equal(p.peer.state().snapshot!.friends[0].unread, 0)
})

test('studio social: only a current versioned task triggers inference, never chat or a stale draft', async t => {
  const calls: [number, number][] = []
  const p = await pair(t, async request => {
    calls.push([request.id, request.taskRevision])
    return '任务结果'
  })
  const { owner, peer, toAlice, toBob, send } = p
  const token = p.bobDb.prepare('SELECT token FROM local_team').get()!.token
  assert.ok(token && !JSON.stringify(peer.state()).includes(String(token)))
  assert.equal(JSON.stringify(peer.state()).includes(process.cwd()), false)
  await assert.rejects(owner.login({ handle: 'bob', password }), { code: 'signed_in' })
  await assert.rejects(peer.history({ ...toAlice, friendshipId: 'stale' }), { code: 'friendship_changed' })
  const tools = friendConversations(p.bobDb, peer, () => false)
  const scope = ownerTurn(tools)
  assert.equal(tools.contextSignal(scope), undefined)
  assert.equal((await tools.ask(scope, 'a', 'alice', '不允许')).status, 'denied')
  const draft = { ...toBob, kind: 'ask', clientId: 'preview', text: '预览正文' } as const
  await assert.rejects(owner.send(draft), { code: 'task_upgrade_required' })
  await assert.rejects(owner.send({ ...draft, taskRevision: 1 }), { code: 'agent_access_denied' })
  // @ts-expect-error A legacy caller cannot send private messages even before a grant exists.
  await assert.rejects(owner.send({ ...draft, kind: 'text' }), { code: 'invalid_input' })
  await p.access()
  assert.deepEqual(peer.state().localTaskAccess, [toAlice.friendshipId])
  assert.deepEqual(owner.state().localTaskAccess, [])
  assert.equal(peer.state().snapshot!.friends[0].agentAccess?.through, 0)
  for (const kind of ['text', 'reply', undefined, null]) {
    // @ts-expect-error Legacy JavaScript calls must not be promoted to tasks.
    await assert.rejects(owner.send({ ...draft, kind, taskRevision: 1 }), { code: 'invalid_input' })
  }
  assert.deepEqual(calls, [])
  assert.deepEqual((await owner.history(toBob)).messages, [])
  const task = await send('请读便签')
  await p.replied(task.id)
  assert.deepEqual(calls, [[task.id, 1]])
  // @ts-expect-error Reject the removed channel instead of treating it as an Agent request.
  await assert.rejects(owner.history({ ...toBob, channel: 'chat' }), { code: 'invalid_input' })
  assert.deepEqual((await owner.history({ ...toBob, channel: 'agent' })).messages.map(m => m.kind), ['ask', 'reply'])
  // @ts-expect-error Do not mark an Agent message read via the old channel.
  await assert.rejects(peer.read({ ...toAlice, through: task.id, channel: 'chat' }), { code: 'invalid_input' })
  assert.equal(peer.state().snapshot!.friends[0].unread, 1)
  await peer.read({ ...toAlice, through: task.id })
  assert.equal(peer.state().snapshot!.friends[0].unread, 0)
  await p.access(false)
  await p.access()
  await assert.rejects(owner.send({ ...draft, taskRevision: 1 }), { code: 'agent_access_changed' })
  await assert.rejects(peer.taskAccess({ ...toAlice, allowed: false, revision: 1 }), { code: 'agent_access_changed' })
  const next = await send('重新授权')
  await p.replied(next.id)
  assert.deepEqual(calls, [[task.id, 1], [next.id, 3]])
})

test('studio social: results stay queryable after a revoke but never cross an account change', async t => {
  const p = await pair(t, async () => '交付结果')
  await p.access()
  const task = await p.send('查询任务')
  await p.replied(task.id)
  const input = { ...p.toBob, clientId: task.clientId }
  await p.access(false)
  assert.deepEqual(await p.owner.agentReply(input), { id: task.id, status: 'answered', text: '交付结果' })
  await assert.rejects(p.owner.agentReply({ ...input, friendshipId: 'stale' }), { code: 'friendship_changed' })
  const fetched = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const get = TeamClient.prototype.agentReply
  t.mock.method(TeamClient.prototype, 'agentReply', async function (this: TeamClient, ...args: Parameters<typeof get>) {
    const reply = await get.call(this, ...args)
    fetched.resolve()
    await release.promise
    return reply
  })
  const late = p.owner.agentReply(input)
  await fetched.promise
  await p.owner.logout()
  release.resolve()
  await assert.rejects(late, { code: 'session_changed' })
  await assert.rejects(p.owner.agentReply(input), { code: 'signed_out' })
})

test('studio social: only a current desktop approval creates local consent; requests and declines never run tasks', async t => {
  const calls: number[] = []
  const p = await pair(t, async request => { calls.push(request.id); return '完成' })
  const { owner, peer, toAlice, toBob, until } = p
  const outgoing = () => owner.state().snapshot?.friends[0].accessRequest?.outgoing
  const incoming = () => peer.state().snapshot?.friends[0].accessRequest?.incoming
  const request = { ...toBob, action: 'request', revision: 0 } as const
  await owner.accessRequest(request)
  await until(() => !!incoming() && outgoing() === 'pending')
  const decision = { ...toAlice, revision: 0, requestId: incoming()! }
  await assert.rejects(p.send('还没允许'), { code: 'agent_access_denied' })
  await peer.accessRequest({ ...decision, action: 'decline' })
  await until(() => outgoing() === 'declined')
  await assert.rejects(peer.taskAccess({ ...decision, allowed: true }), { code: 'agent_access_changed' })
  assert.deepEqual(peer.state().localTaskAccess, [])
  assert.deepEqual(peer.state().pending, [])
  assert.deepEqual(calls, [])

  await p.access()
  assert.equal(outgoing(), undefined)
  await p.access(false)
  await owner.accessRequest({ ...request, revision: 2 })
  await until(() => !!incoming())
  await peer.taskAccess({ ...toAlice, revision: 2, requestId: incoming()!, allowed: true })
  await until(() => !!owner.state().snapshot?.friends[0].agentAccess?.canAsk)
  assert.deepEqual(peer.state().localTaskAccess, [toAlice.friendshipId])
  assert.equal(incoming(), undefined)
  const task = await p.send('允许后执行')
  await p.replied(task.id)
  assert.deepEqual(calls, [task.id])
  await p.access(false)
  assert.deepEqual(peer.state().localTaskAccess, [])
})

test('studio social: a matching legacy grant plus relay-only consent cannot authorize local execution', async t => {
  const calls: number[] = []
  const p = await pair(t, async request => { calls.push(request.id); return '任务结果' })
  const { bobDb, toAlice, until } = p
  const { relay } = p.peer
  const token = String(bobDb.prepare('SELECT token FROM local_team').get()!.token)
  await p.peer.close()
  bobDb.exec('CREATE TABLE local_grants (relay TEXT, owner TEXT, friendshipId TEXT, through INTEGER, revision INTEGER)')
  bobDb.prepare('INSERT INTO local_grants VALUES (?, ?, ?, 0, 1)').run(relay, 'bob', toAlice.friendshipId)
  await new TeamClient(relay, token).taskAccess('alice', toAlice.friendshipId, true, 0)
  await until(() => !!p.owner.state().snapshot?.friends[0].agentAccess?.canAsk)
  const early = await p.send('仅有中转授权')
  p.restart()
  await until(() => p.peer.state().snapshot?.friends[0].last?.id === early.id)
  assert.deepEqual(p.peer.state().localTaskAccess, [])
  assert.deepEqual(p.peer.state().pending, [])
  await assert.rejects(p.access(), { code: 'task_access_reset_required' })
  assert.throws(() => p.peer.pendingQuestion({ ...toAlice, id: early.id }), { code: 'unknown_request' })
  await p.access(false)
  await p.access()
  const next = await p.send('重新同意')
  await p.replied(next.id)
  assert.deepEqual(calls, [next.id])
  await p.peer.logout()
  assert.equal(bobDb.prepare('SELECT revision FROM local_grants').get()!.revision, 1)
  assert.deepEqual(bobDb.prepare('SELECT * FROM local_task_grants').all(), [])
})

for (const change of ['different login', 'different workspace']) {
  test('studio social: a ' + change + ' cannot resume an old grant', async t => {
    const calls: number[] = []
    const p = await pair(t, async request => { calls.push(request.id); return '任务结果' })
    const { peer, friendshipId } = p.toAlice
    const { relay } = p.peer
    await p.access()
    await p.peer.close()
    if (change === 'different login') {
      const other = new TeamClient(relay, (await loginPhone(relay, bob)).token)
      await other.taskAccess(peer, friendshipId, false, 1)
      await other.taskAccess(peer, friendshipId, true, 2)
      await p.until(() => p.owner.state().snapshot?.friends[0].agentAccess?.canAskRevision === 3)
    } else {
      p.bobDb.prepare('UPDATE local_task_grants SET workspace = ?').run('/other/fixture')
    }
    const early = await p.send('不应接管')
    p.restart()
    await p.until(() => p.peer.state().snapshot?.friends[0].last?.id === early.id)
    assert.deepEqual(p.peer.state().localTaskAccess, [])
    assert.deepEqual(p.peer.state().pending, [])
    await assert.rejects(p.access(), { code: 'task_access_reset_required' })
    await p.access(false)
    await p.access()
    const next = await p.send('重新授权')
    await p.replied(next.id)
    assert.deepEqual(calls, [next.id])
  })
}

test('studio social: local consent rejects wrong task revisions, senders and pre-grant IDs', async t => {
  const calls: number[] = []
  const p = await pair(t, async request => { calls.push(request.id); return '任务结果' })
  await p.ownerAccess()
  const original = await p.peer.send({ ...p.toAlice, text: '切点', kind: 'ask', clientId: 'earlier', taskRevision: 1 })
  await p.replied(original.id)
  const before = p.owner.state().snapshot!.friends[0].last!
  await p.access()
  await p.peer.close()
  const stale = await p.send('错误版本')
  const wrong = await p.send('错误发件人')
  const valid = await p.send('有效')
  const pending = TeamClient.prototype.pending
  t.mock.method(TeamClient.prototype, 'pending', async function (this: TeamClient, ...args: Parameters<typeof pending>) {
    const rows = await pending.call(this, ...args)
    if (rows[0]?.to !== 'bob') return rows
    return [{ ...rows[0], id: before.id }, ...rows.map(m => m.id === stale.id ? { ...m, taskRevision: 3 }
      : m.id === wrong.id ? { ...m, from: 'carol' } : m)]
  })
  p.restart()
  await p.replied(valid.id)
  assert.deepEqual(calls, [valid.id])
})

test('studio social: deletion and re-adding do not transfer a grant, even from an old window', async t => {
  const calls: number[] = []
  const p = await pair(t, async request => { calls.push(request.id); return '任务结果' })
  const { owner, peer, toAlice, toBob, until } = p
  await p.access()
  const remove = { action: 'remove', handle: bob.handle, friendshipId: toBob.friendshipId } as const
  await owner.friend(remove)
  await until(() => peer.state().snapshot?.friends.length === 0)
  await owner.friend({ action: 'request', handle: bob.handle })
  await until(() => peer.state().snapshot?.incoming.length === 1)
  await peer.friend({ action: 'accept', handle: alice.handle })
  await until(() => owner.state().snapshot?.friends.length === 1)
  assert.deepEqual(peer.state().localTaskAccess, [])
  await assert.rejects(p.send('旧会话'), { code: 'friendship_changed' })
  await assert.rejects(peer.taskAccess({ ...toAlice, allowed: true, revision: 0 }), { code: 'friendship_changed' })
  const current = owner.state().snapshot!.friends[0].friendshipId
  assert.notEqual(current, toAlice.friendshipId)
  await peer.taskAccess({ peer: 'alice', friendshipId: current, allowed: true, revision: 0 })
  await assert.rejects(owner.friend(remove), { code: 'friendship_changed' })
  assert.deepEqual(peer.state().localTaskAccess, [current])
  assert.deepEqual(calls, [])
})

test('studio social: negotiated Agent history alone cannot authorize execution on an older relay', async t => {
  const p = await pair(t, async () => '已完成')
  await p.access()
  const task = await p.send('原任务')
  await p.replied(task.id)
  await p.peer.close()
  t.mock.method(TeamClient.prototype, 'pending', async () => { throw accessUnsupported() })
  // A read refreshes only its own login. Refresh the sender under the legacy protocol too.
  await p.owner.read({ ...p.toBob, through: p.owner.state().snapshot!.friends[0].last!.id })
  assert.equal(p.owner.state().taskAccessSupported, false)
  p.restart()
  await p.until(() => p.peer.status === 'online' && !!p.peer.state().snapshot)
  const state = p.peer.state()
  assert.equal(state.status, 'online')
  assert.equal(state.error, null)
  assert.equal(state.taskAccessSupported, false)
  assert.deepEqual(state.localTaskAccess, [])
  assert.deepEqual(state.pending, [])
  assert.equal(state.snapshot!.friends[0].agentAccess?.canAsk, false)
  assert.deepEqual((await p.peer.history(p.toAlice)).messages.map(row => row.kind), ['ask', 'reply'])
  assert.equal(p.peer.state().snapshot?.friends[0].unread, 1)
  await p.peer.read({ ...p.toAlice, through: task.id })
  assert.equal(p.peer.state().snapshot?.friends[0].unread, 0)
  await assert.rejects(p.access(), { code: 'agent_access_unsupported' })
  await assert.rejects(p.send('任务'), { code: 'agent_access_unsupported' })
  const tools = friendConversations(p.bobDb, p.peer, () => false)
  const scope = ownerTurn(tools)
  assert.equal(tools.contextSignal(scope), undefined)
  assert.equal(tools.list(scope).status, 'denied')
  assert.equal((await tools.ask(scope, 'a', 'alice', '不能发送')).status, 'denied')
})

test('studio social: a mixed-only relay shows the upgrade error without exposing a directory or running queued work', async t => {
  const calls: number[] = []
  const p = await pair(t, async request => { calls.push(request.id); return '不应执行' })
  await p.access()
  await p.peer.close()
  await p.send('等待接收')
  t.mock.method(TeamClient.prototype, 'snapshot', async () => { throw accessUnsupported() })
  p.restart()
  await p.until(() => !!p.peer.state().error)
  const state = p.peer.state()
  assert.match(state.error!, /升级中转/)
  assert.equal(state.snapshot, null)
  assert.deepEqual(state.localTaskAccess, [])
  assert.deepEqual(state.pending, [])
  assert.deepEqual(calls, [])
})

test('studio social: scoped queues are independent of reads and serial across friendships', async t => {
  const calls: number[] = []
  const gate = Promise.withResolvers<string>()
  const p = await pair(t, async request => {
    calls.push(request.id)
    return gate.promise
  })
  const { peer, send, until, toAlice } = p
  await p.access()
  const { relay } = peer
  const { token } = await provision(relay, { handle: 'carol', displayName: '卡萝', password })
  const carol = new TeamClient(relay, token)
  await carol.friend('request', bob.handle)
  await until(() => peer.state().snapshot?.incoming[0]?.handle === 'carol')
  await peer.friend({ action: 'accept', handle: 'carol' })
  const friendshipId = peer.state().snapshot!.friends.find(f => f.handle === 'carol')!.friendshipId
  await peer.taskAccess({ peer: 'carol', friendshipId, allowed: true, revision: 0 })
  const first = await send('最早的任务')
  try {
    const other = await carol.send({
      to: bob.handle, friendshipId, text: '另一会话', kind: 'ask', clientId: 'other', taskRevision: 1,
    })
    const second = await send('第二条任务')
    await until(() => peer.state().snapshot?.friends[0].last?.id === second.id && peer.state().pending.length === 3)
    await peer.read({ ...toAlice, through: second.id, channel: 'agent' })
    const state = peer.state()
    assert.deepEqual(state.pending, [first.id, other.id, second.id])
    assert.deepEqual(state.pendingByFriend, { [toAlice.friendshipId]: [first.id, second.id], [friendshipId]: [other.id] })
    assert.doesNotMatch(JSON.stringify(state), /最早的任务/)
    const input = { ...toAlice, id: first.id }
    assert.deepEqual(peer.pendingQuestion(input), { id: first.id, text: first.text, createdAt: first.createdAt })
    for (const id of [other.id, second.id + 1]) {
      assert.throws(() => peer.pendingQuestion({ ...toAlice, id }), { code: 'unknown_request' })
    }
    await assert.rejects(peer.answer({ ...input, resendId: 'old' }), { code: 'delivery_expired' })
    assert.deepEqual(calls, [first.id])
    assert.deepEqual(state.answering, [first.id])
    gate.resolve('结果')
    await until(() => !peer.state().pending.length && !peer.state().answering.length)
    assert.deepEqual(calls, [first.id, other.id, second.id])
    assert.throws(() => peer.pendingQuestion(input), { code: 'unknown_request' })
  } finally { gate.resolve('结果') }
})

test('studio social: failure and invalid results survive duplicate enable and restart without replay', async t => {
  const calls: number[] = []
  const p = await pair(t, async request => {
    calls.push(request.id)
    if (calls.length === 1) throw new Error('private provider details')
    if (calls.length === 2) return 'x'.repeat(16385)
    return '正常结果'
  })
  await p.access()
  const failed = await p.send('首次失败')
  const invalid = await p.send('过长结果')
  await p.until(() => !!p.peer.state().failures[invalid.id])
  const state = p.peer.state()
  assert.doesNotMatch(state.failures[failed.id], /private provider/)
  assert.match(state.failures[invalid.id], /16,384/)
  assert.deepEqual(state.pending, [])
  assert.deepEqual(state.resendIds, {})
  await p.access()
  const grant = p.bobDb.prepare('SELECT through, claimedThrough FROM local_task_grants').get()!
  assert.equal(grant.through, 0)
  assert.equal(grant.claimedThrough, invalid.id)
  await p.peer.close()
  const next = await p.send('重启后继续')
  p.restart()
  await p.replied(next.id)
  await p.until(() => !p.peer.state().answering.length)
  assert.deepEqual(calls, [failed.id, invalid.id, next.id])
  assert.deepEqual(p.peer.state().pending, [])
  assert.match(p.peer.state().failures[failed.id], /不再执行/)
  assert.match(p.peer.state().failures[invalid.id], /不再执行/)
  const { messages } = await p.owner.history(p.toBob)
  assert.deepEqual(messages.filter(m => m.kind === 'reply').map(m => m.replyTo), [next.id])
})

test('studio social: stop only the bound run, ignore its late result and drain the queue', async t => {
  const started = Promise.withResolvers<AbortSignal>()
  const late = Promise.withResolvers<string>()
  const calls: number[] = []
  const p = await pair(t, async (request, signal) => {
    calls.push(request.id)
    if (calls.length > 1) return '继续执行'
    started.resolve(signal)
    return late.promise
  })
  await p.access()
  const first = await p.send('请停止这一条')
  const signal = await started.promise
  const next = await p.send('下一条')
  try {
    await p.until(() => p.peer.state().pending.includes(next.id))
    const stage = p.peer.state().answerStage
    assert.ok(stage?.phase === 'generating')
    const input = { ...p.toAlice, id: first.id, runId: stage.runId }
    assert.throws(() => p.peer.cancelAnswer({ ...input, friendshipId: 'old' }), { code: 'friendship_changed' })
    assert.throws(() => p.peer.cancelAnswer({ ...input, peer: 'carol' }), { code: 'friendship_changed' })
    assert.throws(() => p.peer.cancelAnswer({ ...input, id: next.id }), { code: 'answer_changed' })
    assert.equal(signal.aborted, false)
    p.peer.cancelAnswer(input)
    assert.equal(signal.aborted, true)
    assert.deepEqual(p.peer.state().answerStage, { phase: 'stopping' })
    assert.throws(() => p.peer.cancelAnswer(input), { code: 'answer_changed' })
    assert.deepEqual(calls, [first.id])
  } finally { late.resolve('迟到的结果') }
  await p.replied(next.id)
  await p.until(() => !p.peer.state().answering.length)
  assert.deepEqual(p.peer.state().localTaskAccess, [p.toAlice.friendshipId])
  assert.deepEqual(p.peer.state().pending, [])
  assert.deepEqual(p.peer.state().stopped, [first.id])
  assert.deepEqual(p.peer.state().resendIds, {})
  await p.peer.close()
  const last = await p.send('重启后继续')
  p.restart()
  await p.replied(last.id)
  assert.deepEqual(calls, [first.id, next.id, last.id])
  const { messages } = await p.owner.history(p.toBob)
  assert.deepEqual(messages.filter(m => m.kind === 'reply').map(m => m.replyTo), [next.id, last.id])
})

test('studio social: disabling aborts generation and discards queued tasks before relay acknowledgment', async t => {
  const started = Promise.withResolvers<AbortSignal>()
  const late = Promise.withResolvers<string>()
  const hold = Promise.withResolvers<void>()
  const calls: number[] = []
  const p = await pair(t, async (request, signal) => {
    calls.push(request.id)
    if (calls.length > 1) return '新任务结果'
    started.resolve(signal)
    return late.promise
  })
  await p.access()
  const first = await p.send('执行中')
  const signal = await started.promise
  const pending = await p.send('待执行')
  const access = TeamClient.prototype.taskAccess
  t.mock.method(TeamClient.prototype, 'taskAccess', async function (this: TeamClient, ...args: Parameters<typeof access>) {
    await hold.promise
    return access.call(this, ...args)
  }, { times: 1 })
  const disabling = p.access(false)
  try {
    assert.ok(signal.aborted)
    assert.deepEqual(p.peer.state().pending, [])
    assert.deepEqual(p.peer.state().localTaskAccess, [])
    assert.throws(() => p.peer.pendingQuestion({ ...p.toAlice, id: pending.id }), { code: 'agent_access_changed' })
    await p.send('授权撤销中')
  } finally {
    late.resolve('不能送达的结果')
    hold.resolve()
  }
  await disabling
  await p.until(() => !p.peer.state().answering.length)
  await assert.rejects(p.send('被拒'), { code: 'agent_access_denied' })
  assert.deepEqual(await p.owner.agentReply({ ...p.toBob, clientId: first.clientId }), { id: first.id, status: 'revoked' })
  assert.deepEqual(p.peer.state().resendIds, {})
  await p.access()
  const next = await p.send('重新开启')
  await p.replied(next.id)
  assert.deepEqual(calls, [first.id, next.id])
})

for (const change of ['logout', 'remote revoke', 'remove friend', 'sync error', 'disconnect']) {
  test('studio social: generation is cancelled on ' + change + ' and cannot deliver a late result', async t => {
    let disconnect: (() => void) | undefined
    if (change === 'disconnect') {
      const subscribe = TeamClient.prototype.subscribe
      t.mock.method(TeamClient.prototype, 'subscribe', function (this: TeamClient, ...args: Parameters<typeof subscribe>) {
        const previous = disconnect
        disconnect = () => { previous?.(); args[1]?.('offline') }
        return subscribe.call(this, ...args)
      })
    }
    const started = Promise.withResolvers<AbortSignal>()
    const late = Promise.withResolvers<string>()
    const calls: number[] = []
    const p = await pair(t, async (request, signal) => {
      calls.push(request.id)
      started.resolve(signal)
      return late.promise
    })
    await p.access()
    const first = await p.send('正在执行')
    const signal = await started.promise
    const { peer, friendshipId } = p.toAlice
    try {
      if (change === 'logout') {
        await p.peer.logout()
        assert.equal(p.peer.status, 'signed-out')
        assert.equal(p.bobDb.prepare('SELECT * FROM local_team').get(), undefined)
        await p.peer.login({ handle: bob.handle, password })
        assert.deepEqual(p.peer.state().localTaskAccess, [])
      } else if (change === 'remote revoke') {
        const other = await loginPhone(p.peer.relay, bob)
        await new TeamClient(p.peer.relay, other.token).taskAccess(peer, friendshipId, false, 1)
        await p.until(() => !p.peer.state().localTaskAccess.length)
      } else if (change === 'remove friend') {
        await p.peer.friend({ action: 'remove', handle: peer, friendshipId })
      } else if (change === 'sync error') {
        t.mock.method(TeamClient.prototype, 'pending', async () => { throw new TeamError(503, 'offline', 'offline') })
        await p.peer.read({ ...p.toAlice, through: first.id })
        await p.until(() => !!p.peer.state().error)
      } else {
        disconnect!()
        assert.equal(p.peer.status, 'offline')
      }
      assert.equal(signal.aborted, true)
    } finally { late.resolve('不应送达') }
    await p.until(() => !p.peer.state().answering.length)
    assert.deepEqual(calls, [first.id])
    assert.deepEqual(p.peer.state().pending, [])
    assert.deepEqual(p.peer.state().resendIds, {})
    if (change === 'remove friend') return
    assert.equal((await p.owner.history(p.toBob)).messages.some(m => m.kind === 'reply'), false)
  })
}

// Drive the recipient's stream separately from its real relay requests, including the
// interval between receiving SSE headers and reading the first notification.
function restartWithManualStream(t: TestContext, p: Awaited<ReturnType<typeof pair>>) {
  const subscribe = t.mock.method(TeamClient.prototype, 'subscribe', () => () => {}, { times: 1 })
  p.restart()
  const { this: client, arguments: [refresh, status] } = subscribe.mock.calls[0]
  assert.ok(client instanceof TeamClient && refresh && status)
  status('online')
  return { client, refresh, status }
}

test('studio social: reconnect discards a delayed pre-disconnect snapshot before the first SSE refresh', async t => {
  const calls: number[] = []
  const p = await pair(t, async task => { calls.push(task.id); return '不应执行' })
  await p.access()
  await p.ownerAccess()
  await p.peer.close()
  const { client, refresh, status } = restartWithManualStream(t, p)
  refresh()
  await p.until(() => p.peer.state().localTaskAccess.length === 1)
  const preview = p.peer.agentDirectory().accessSignal
  const { id } = await p.send('断线后撤销')
  const fetched = Promise.withResolvers<void>()
  const old = Promise.withResolvers<void>()
  const fresh = Promise.withResolvers<void>()
  const snapshot = client.snapshot.bind(client)
  t.mock.method(client, 'snapshot', async (...args: Parameters<typeof snapshot>) => {
    const response = await snapshot(...args)
    fetched.resolve()
    await old.promise
    return response
  }, { times: 1 })
  const send = t.mock.method(client, 'send')
  refresh()
  await fetched.promise
  status('offline')
  assert.equal(preview.aborted, true)
  const other = await loginPhone(p.peer.relay, bob)
  await new TeamClient(p.peer.relay, other.token).taskAccess('alice', p.toAlice.friendshipId, false, 1)
  await p.owner.taskAccess({ ...p.toBob, allowed: false, revision: 1 })
  const next = t.mock.method(client, 'snapshot', async (...args: Parameters<typeof snapshot>) => {
    await fresh.promise
    return snapshot(...args)
  })
  status('online')
  old.resolve()
  try {
    await t.waitFor(() => assert.equal(next.mock.callCount(), 1))
    assert.equal(p.bobDb.prepare('SELECT claimedThrough FROM local_task_grants').get()!.claimedThrough, 0)
    assert.deepEqual(calls, [])
    assert.deepEqual(p.peer.state().localTaskAccess, [])
    assert.equal(p.peer.state().snapshot?.friends[0].agentAccess?.canAsk, false)
    assert.throws(() => p.peer.agentDirectory(), { code: 'offline' })
    assert.throws(() => p.peer.pendingQuestion({ ...p.toAlice, id }), { code: 'offline' })
    await assert.rejects(p.peer.send({ ...p.toAlice, kind: 'ask', taskRevision: 1, text: '旧预览', clientId: 'old' }),
      { code: 'offline' })
  } finally { fresh.resolve() }
  await p.until(() => p.peer.state().snapshot?.friends[0].agentAccess?.revision === 2)
  assert.equal(p.peer.agentDirectory().friends[0].agentAccess?.canAsk, false)
  assert.deepEqual(p.peer.state().pending, [])
  assert.deepEqual(calls, [])
  assert.equal(send.mock.callCount(), 0)
})

test('studio social: reconnect needs no SSE refresh to sync replies or run a valid task despite a late error', async t => {
  const calls: number[] = []
  const delayed = Promise.withResolvers<string>()
  const p = await pair(t, async task => { calls.push(task.id); return '正常结果' }, () => delayed.promise)
  await p.access()
  await p.ownerAccess()
  const sent = await p.peer.send({ ...p.toAlice, text: '首帧未到', kind: 'ask', clientId: 'offline', taskRevision: 1 })
  await p.peer.close()
  delayed.resolve('离线回复')
  await p.replied(sent.id)
  const { client, refresh, status } = restartWithManualStream(t, p)
  await p.until(() => p.peer.status === 'online' && p.peer.state().snapshot?.friends[0].last?.replyTo === sent.id)
  assert.deepEqual(calls, [])
  const { id } = await p.send('仍然授权的任务')
  const late = Promise.withResolvers<void>()
  const previous = t.mock.method(client, 'pending', async () => {
    await late.promise
    throw new TeamError(401, 'expired', '旧连接的错误')
  }, { times: 1 })
  refresh()
  assert.equal(previous.mock.callCount(), 1)
  status('offline')
  status('online')
  try {
    await p.replied(id)
  } finally { late.resolve() }
  await setImmediate()
  assert.equal(p.peer.status, 'online')
  assert.deepEqual(p.peer.state().localTaskAccess, [p.toAlice.friendshipId])
  assert.deepEqual(calls, [id])
})

for (const change of ['failed removal', 'failed revocation', 'confirmed removal', 'confirmed revocation']) {
  test('studio social: a delivery interrupted by ' + change + ' loses local authority immediately', async t => {
    let calls = 0
    const p = await pair(t, async () => '结果 ' + ++calls)
    const sending = Promise.withResolvers<AbortSignal>()
    const release = Promise.withResolvers<void>()
    const send = TeamClient.prototype.send
    t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, body: SendMessage, signal?: AbortSignal) {
      if (body.kind !== 'reply') return send.call(this, body)
      sending.resolve(signal!)
      await release.promise
      throw new TeamError(503, 'unreachable', 'offline')
    })
    await p.access()
    await p.send('投递中撤权')
    const removal = change.endsWith('removal')
    const revoke = () => removal
      ? p.peer.friend({ action: 'remove', handle: p.toAlice.peer, friendshipId: p.toAlice.friendshipId })
      : p.access(false)
    try {
      const signal = await sending.promise
      if (change.startsWith('failed')) {
        const unavailable = async () => { throw new TeamError(503, 'unreachable', 'offline') }
        if (removal) t.mock.method(TeamClient.prototype, 'friend', unavailable, { times: 1 })
        else t.mock.method(TeamClient.prototype, 'taskAccess', unavailable, { times: 1 })
        await assert.rejects(revoke(), { code: 'unreachable' })
        await assert.rejects(p.access(), { code: 'task_access_reset_required' })
      } else await revoke()
      assert.equal(signal.aborted, true)
    } finally { release.resolve() }
    await p.until(() => !p.peer.state().answering.length)
    assert.deepEqual(p.peer.state().localTaskAccess, [])
    assert.deepEqual(p.peer.state().pending, [])
    assert.deepEqual(p.peer.state().resendIds, {})
    assert.equal(calls, 1)
  })
}

test('studio social: retry only the original result without rerunning, leaking it or enabling late cancellation', async t => {
  let calls = 0
  const generated = Promise.withResolvers<string>()
  const p = await pair(t, async () => ++calls === 1 ? generated.promise : '第二条结果')
  const attempts: SendMessage[] = []
  const send = TeamClient.prototype.send
  const sending = Promise.withResolvers<void>()
  const fail = Promise.withResolvers<void>()
  const resend = Promise.withResolvers<void>()
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, body: SendMessage) {
    if (body.kind !== 'reply') return send.call(this, body)
    attempts.push(body)
    if (attempts.length === 1) {
      sending.resolve()
      await fail.promise
      throw new TeamError(503, 'unreachable', body.text)
    }
    await resend.promise
    const delivered = await send.call(this, body)
    if (attempts.length === 3) throw new Error('lost acknowledgment')
    return delivered
  })

  await p.access()
  const first = await p.send('第一次投递未到达')
  const input = { ...p.toAlice, id: first.id }
  try {
    await p.until(() => p.peer.state().answerStage?.phase === 'generating')
    const stage = p.peer.state().answerStage
    assert.ok(stage?.phase === 'generating')
    const stop = { ...input, runId: stage.runId }
    generated.resolve('private-answer')
    await sending.promise
    assert.deepEqual(p.peer.state().answerStage, { phase: 'sending' })
    assert.throws(() => p.peer.cancelAnswer(stop), { code: 'answer_changed' })
    fail.resolve()
    await p.until(() => Boolean(p.peer.state().resendIds[first.id]))
    const state = p.peer.state()
    const resendId = state.resendIds[first.id]
    assert.doesNotMatch(JSON.stringify(state), /private-answer/)
    assert.ok(state.failures[first.id])
    await p.peer.read({ ...p.toAlice, through: first.id })
    assert.equal(attempts.length, 1)
    await assert.rejects(p.peer.answer({ ...input, resendId: 'stale' }), { code: 'delivery_expired' })
    await p.peer.answer({ ...input, resendId })
    assert.deepEqual(p.peer.state().answerStage, { phase: 'sending' })
    assert.throws(() => p.peer.cancelAnswer(stop), { code: 'answer_changed' })
  } finally {
    generated.resolve('private-answer')
    fail.resolve()
    resend.resolve()
  }
  await p.replied(first.id)
  await p.until(() => !p.peer.state().answering.length)
  assert.deepEqual(attempts[1], attempts[0])
  assert.equal(calls, 1)
  assert.deepEqual(p.peer.state().resendIds, {})

  const second = await p.send('中转已写入，但响应丢失')
  await p.replied(second.id)
  await p.until(() => !p.peer.state().pending.includes(second.id) && !p.peer.state().answering.length)
  assert.equal(calls, 2)
  assert.equal(attempts.length, 3)
  assert.deepEqual(p.peer.state().failures, {})
  assert.deepEqual(p.peer.state().resendIds, {})
})

test('studio social: uncertain delivery does not survive logout or regenerate on restart', async t => {
  const calls: number[] = []
  const p = await pair(t, async task => { calls.push(task.id); return '未发送正文' })
  const send = TeamClient.prototype.send
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, body: SendMessage) {
    if (body.kind !== 'reply') return send.call(this, body)
    throw new Error('offline')
  })
  await p.access()
  const { id } = await p.send('投递未确认')
  await p.until(() => Boolean(p.peer.state().resendIds[id]))
  const resend = { ...p.toAlice, id, resendId: p.peer.state().resendIds[id] }
  await p.peer.close()
  p.restart()
  await p.until(() => !!p.peer.state().failures[id])
  assert.deepEqual(p.peer.state().pending, [])
  assert.deepEqual(p.peer.state().resendIds, {})
  await assert.rejects(p.peer.answer(resend), { code: 'delivery_expired' })
  await p.peer.logout()
  await p.peer.login({ handle: bob.handle, password })
  await assert.rejects(p.peer.answer(resend), { code: 'delivery_expired' })
  assert.deepEqual(calls, [id])
})

test('studio social: six executions per minute; stale clicks cannot bypass cooldown', async t => {
  let calls = 0
  const p = await pair(t, async () => '结果 ' + ++calls)
  await p.access()
  const requests: Message[] = []
  for (let i = 0; i < 7; i++) requests.push(await p.send('任务 ' + i))
  const id = requests[6].id
  await p.until(() => p.peer.state().pending.length === 1 &&
    p.peer.state().pending[0] === id && !p.peer.state().answering.length)
  assert.equal(calls, 6)
  await assert.rejects(p.peer.answer({ ...p.toAlice, id, resendId: 'stale' }), { code: 'delivery_expired' })
  assert.equal(calls, 6)
  await p.access(false)
  assert.deepEqual(p.peer.state().pending, [])
})

for (const result of ['confirmed', 'lost', 'storage failure']) {
  test('studio social: no dispatch before durable local consent: grant receipt ' + result, async t => {
    const calls: number[] = []
    const p = await pair(t, async request => { calls.push(request.id); return '任务结果' })
    const resume = Promise.withResolvers<void>()
    if (result === 'storage failure') {
      p.bobDb.exec(`CREATE TRIGGER fail_grant BEFORE INSERT ON local_task_grants
        BEGIN SELECT RAISE(ABORT, 'fixture write error'); END`)
    }
    const access = TeamClient.prototype.taskAccess
    t.mock.method(TeamClient.prototype, 'taskAccess', async function (this: TeamClient, ...args: Parameters<typeof access>) {
      const grant = await access.call(this, ...args)
      await resume.promise
      if (result === 'lost') throw new TeamError(503, 'unreachable', 'offline')
      return grant
    }, { times: 1 })
    const granting = p.access()
    await p.until(() => p.owner.state().snapshot?.friends[0].agentAccess?.canAsk === true)
    const first = await p.send('中转已开启，本机尚未收到响应')
    try {
      await p.until(() => p.peer.state().snapshot?.friends[0].last?.id === first.id)
      assert.deepEqual(p.peer.state().pending, [])
      assert.deepEqual(p.peer.state().localTaskAccess, [])
      assert.deepEqual(calls, [])
    } finally { resume.resolve() }
    if (result !== 'confirmed') {
      await assert.rejects(granting, { code: result === 'lost' ? 'unreachable' : 'local_consent_failed' })
      if (result === 'storage failure') p.bobDb.exec('DROP TRIGGER fail_grant')
      assert.deepEqual(p.peer.state().localTaskAccess, [])
      await assert.rejects(p.access(), { code: 'task_access_reset_required' })
      await p.access(false)
      await p.access()
    } else {
      await granting
      await p.replied(first.id)
    }
    await p.peer.close()
    const next = await p.send('重启后接收')
    p.restart()
    await p.replied(next.id)
    assert.deepEqual(calls, result === 'confirmed' ? [first.id, next.id] : [next.id])
  })
}

function failGrantDeletion(db: DatabaseSync) {
  db.exec(`CREATE TRIGGER fail_revoke BEFORE DELETE ON local_task_grants
    BEGIN SELECT RAISE(ABORT, 'private storage failure'); END`)
}

test('studio social: failed grant deletion cannot restore a delivery or accept a new task on refresh or restart', async t => {
  const calls: number[] = []
  const p = await pair(t, async task => { calls.push(task.id); return '未送达' })
  const send = TeamClient.prototype.send
  t.mock.method(TeamClient.prototype, 'send', async function (this: TeamClient, body: SendMessage) {
    if (body.kind === 'reply') throw new Error('offline')
    return send.call(this, body)
  })
  await p.access()
  const { id } = await p.send('已有结果')
  await p.until(() => Boolean(p.peer.state().resendIds[id]))
  const resend = { ...p.toAlice, id, resendId: p.peer.state().resendIds[id] }
  failGrantDeletion(p.bobDb)
  t.mock.method(TeamClient.prototype, 'taskAccess', async () => {
    throw new TeamError(503, 'unreachable', 'offline')
  }, { times: 1 })
  await assert.rejects(p.access(false), { code: 'local_cleanup_failed', message: /中转.*未确认.*重启/ })
  const next = await p.send('中转尚未撤销')
  await p.until(() => p.peer.state().snapshot?.friends[0].last?.id === next.id)
  assert.deepEqual(p.peer.state().localTaskAccess, [])
  assert.deepEqual(p.peer.state().pending, [])
  assert.deepEqual(p.peer.state().resendIds, {})
  await assert.rejects(p.peer.answer(resend), { code: 'delivery_expired' })
  await assert.rejects(p.access(false), { code: 'local_cleanup_failed', message: /中转已撤销授权/ })
  await p.until(() => p.owner.state().snapshot?.friends[0].agentAccess?.canAsk === false)
  await p.peer.close()
  p.restart()
  await p.until(() => !!p.peer.state().snapshot)
  assert.deepEqual(p.peer.state().localTaskAccess, [])
  assert.deepEqual(p.peer.state().pending, [])
  assert.deepEqual(calls, [id])
})

for (const change of ['logout', 'expiry', 'remove', 'remote revoke']) {
  test('studio social: failed grant deletion still stops a blocked task on ' + change, async t => {
    const started = Promise.withResolvers<AbortSignal>()
    const late = Promise.withResolvers<string>()
    const p = await pair(t, async (_, signal) => { started.resolve(signal); return late.promise })
    await p.access()
    const token = String(p.bobDb.prepare('SELECT token FROM local_team').get()!.token)
    const session = new TeamClient(p.peer.relay, token)
    failGrantDeletion(p.bobDb)
    await p.send('执行中')
    const signal = await started.promise
    const send = t.mock.method(TeamClient.prototype, 'send')
    const { peer, friendshipId } = p.toAlice
    try {
      if (change === 'remove') {
        await assert.rejects(p.peer.friend({ action: 'remove', handle: peer, friendshipId }),
          { code: 'local_cleanup_failed', message: /中转已删除好友/ })
        await p.until(() => p.owner.state().snapshot?.friends.length === 0)
      } else if (change === 'remote revoke') {
        await session.taskAccess(peer, friendshipId, false, 1)
        await p.until(() => p.peer.state().snapshot?.friends[0].agentAccess?.allowed === false)
      } else if (change === 'expiry') {
        await session.logout()
        await p.until(() => p.peer.status === 'expired')
      } else {
        await assert.rejects(p.peer.logout(), { code: 'local_cleanup_failed', message: /中转已撤销登录/ })
        assert.equal(p.peer.status, 'signed-out')
        await assert.rejects(session.snapshot(), { status: 401 })
      }
      assert.equal(signal.aborted, true)
      assert.deepEqual(p.peer.state().pending, [])
      assert.deepEqual(p.peer.state().localTaskAccess, [])
      assert.match(p.peer.state().error!, /本机.*清理失败/)
    } finally { late.resolve('不应送达') }
    await p.until(() => !p.peer.state().answering.length)
    assert.equal(send.mock.callCount(), 0)
    if (change === 'logout' || change === 'expiry') {
      p.bobDb.exec('DROP TRIGGER fail_revoke')
      await p.peer.login({ handle: bob.handle, password })
      assert.deepEqual(p.peer.state().localTaskAccess, [])
    }
  })
}

test('studio social: failed task claim is visible and cannot execute before the claim is durable', async t => {
  const calls: number[] = []
  const p = await pair(t, async task => { calls.push(task.id); return '任务结果' })
  await p.access()
  p.bobDb.exec(`CREATE TRIGGER fail_claim BEFORE UPDATE ON local_task_grants
    BEGIN SELECT RAISE(ABORT, 'private storage failure'); END`)
  const { id } = await p.send('等待认领')
  await p.until(() => !!p.peer.state().error)
  assert.match(p.peer.state().error!, /认领.*未执行/)
  assert.deepEqual(calls, [])
  assert.deepEqual(p.peer.state().pending, [id])
  assert.equal(p.bobDb.prepare('SELECT claimedThrough FROM local_task_grants').get()!.claimedThrough, 0)
  p.bobDb.exec('DROP TRIGGER fail_claim')
  await p.peer.read({ ...p.toAlice, through: id })
  await p.replied(id)
  assert.deepEqual(calls, [id])
  assert.equal(p.bobDb.prepare('SELECT claimedThrough FROM local_task_grants').get()!.claimedThrough, id)
})
