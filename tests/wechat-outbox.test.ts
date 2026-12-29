import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const { bundleWechatOutbox } = await import(new URL('../scripts/workbench/wechat.mjs', import.meta.url).href)
const text = (key: string) => ({ idempotencyKey: key, conversationId: 'peer', kind: 'text', content: key })
type Dispatch = { requestId: string; conversationId: string; kind: string; content: string }

test('the bundled WeChat outbox uses the real scheduler with only a local send callback', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark-wechat-outbox-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const outfile = join(root, 'outbox.mjs')
  await bundleWechatOutbox('vendor/wx-bridge', outfile)
  const { createOutbox } = await import(pathToFileURL(outfile).href)

  function session(t: TestContext) {
    const clock = { now: Date.parse('2026-12-29T12:00:00+08:00') }
    t.mock.method(Date, 'now', () => clock.now)
    const queue = createOutbox(root)
    t.after(() => queue.close())
    const calls: Dispatch[] = []
    const send = async (item: Dispatch) => { calls.push(item) }
    return { queue, clock, calls, send }
  }

  await t.test('successive authorizations need no cooldown and retain the quote, attachment and recipient', async t => {
    const { queue, send, calls } = session(t)
    const mediaPath = join(root, 'snapshot.txt')
    writeFileSync(mediaPath, 'fixture')
    const file = { kind: 'file', conversationId: 'room@chatroom', fileName: '附件.txt', mediaPath }
    assert.equal(await queue.deliver(text('first'), send), 'sent')
    assert.equal(await queue.deliver({ ...text('first'), conversationId: 'other' }, send), 'blocked')
    assert.equal(await queue.deliver({ ...text('second'), quoteMessageId: 'message-1' }, send), 'sent')
    assert.equal(await queue.deliver({ ...file, idempotencyKey: 'third' }, send), 'sent')
    assert.deepEqual(calls.map(({ requestId, ...message }) => {
      assert.match(requestId, /^out_[a-f0-9]{32}$/)
      return message
    }), [
      { kind: 'text', conversationId: 'peer', content: 'first' },
      { kind: 'text', conversationId: 'peer', content: 'second', quoteMessageId: 'message-1' },
      { ...file, content: '[文件] 附件.txt' },
    ])
    assert.equal(new Set(calls.map(item => item.requestId)).size, 3)
    for (const invalid of [
      { ...text('empty'), content: ' ' },
      { ...file, idempotencyKey: 'caption', content: 'caption' },
      { ...file, idempotencyKey: 'quote', quoteMessageId: 'message-1' },
      { ...file, idempotencyKey: 'missing', mediaPath: join(root, 'missing.txt') },
    ]) assert.equal(await queue.deliver(invalid, send), 'blocked')
    assert.equal(calls.length, 3)
  })

  await t.test('quiet hours and unconfirmed sends cannot leave a retry for the next request', async t => {
    const { queue, clock, calls, send } = session(t)
    clock.now = Date.parse('2026-12-29T23:00:00+08:00')
    assert.equal(await queue.deliver(text('quiet'), send), 'deferred')
    assert.equal(calls.length, 0)
    clock.now = Date.parse('2026-12-30T07:30:00+08:00')
    assert.equal(await queue.deliver(text('quiet'), send), 'blocked')
    for (const code of ['transient', 'risk']) {
      assert.equal(await queue.deliver(text(code), async (item: Dispatch) => {
        await send(item)
        throw Object.assign(new Error('unconfirmed'), { code })
      }), 'unknown')
      clock.now += 60_000
      assert.equal(await queue.deliver(text(code), send), 'blocked')
    }
    assert.equal(await queue.deliver(text('next'), send), 'sent')
    assert.deepEqual(calls.map(item => item.content), ['transient', 'risk', 'next'])
  })

  await t.test('a busy queue blocks overlap; closing before or during dispatch never reports success', async t => {
    const { queue, send, calls } = session(t)
    const release = Promise.withResolvers<void>()
    const pending = queue.deliver(text('in-flight'), async (item: Dispatch) => {
      await send(item)
      await release.promise
    })
    await setImmediate()
    assert.equal(calls.length, 1)
    assert.equal(await queue.deliver(text('concurrent'), send), 'blocked')
    queue.close()
    release.resolve()
    assert.equal(await pending, 'unknown')
    assert.equal(await queue.deliver(text('closed'), send), 'blocked')
    const another = createOutbox(root)
    const cancelled = another.deliver(text('cancelled'), send)
    another.close()
    assert.equal(await cancelled, 'blocked')
    assert.deepEqual(calls.map(item => item.content), ['in-flight'])
  })
})
