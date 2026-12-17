import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawSessionEvent } from '../src/plugins/vendor/token/host/types.ts'
import { createSessionUsage, type UsageStore } from '../src/studio/session-usage.ts'
import { usageCsv } from '../web/src/usage/usageCsv.ts'

test('native usage combines pending live changes and persisted logs without replaying fork prefixes', async () => {
  const now = Date.now()
  const header = { id: 'private-parent', createdAt: now, cwd: '/private/work' }
  const child = { ...header, id: 'private-child', parentSession: header.id }
  const message = (seq: number, outputTokens: number, time = now): RawSessionEvent => ({
    type: 'assistant/message', seq, time, data: {
      turn: 0, step: 0, usage: { inputTokens: 5, outputTokens, cacheReadTokens: 2, cacheWriteTokens: 1 },
      message: { source: { kind: 'model', model: 'deepseek-chat', provider: 'private-provider' } },
      stream: [{ time: now - 50 }, { time: now - 10 }], prompt: 'private-prompt',
    },
  })
  const events: RawSessionEvent[] = [
    { type: 'session/title', seq: 0, time: now, data: { title: 'private-title' } },
    { type: 'step/start', seq: 1, time: now - 100, data: { turn: 0, step: 0 } },
    message(2, 90), message(3, 2),
  ]
  const fork = [...events, message(4, 3, now - 48 * 3600_000)]
  let live = true
  let fail = false
  let revision = 'a'
  let closed = 0
  const reads: (number | undefined)[] = []
  const store: UsageStore = {
    async list() { return [{ header, revision: '1' }, { header: child, revision }] },
    async open(id, access) {
      assert.equal(access, 'read')
      const own = id === header.id
      return {
        inheritedEventCount: own ? 0 : 4,
        async read() {
          if (fail) throw new Error('private-io-failure')
          return { events: own ? events : fork }
        },
        async close() { closed++ },
      }
    },
  }
  const report = createSessionUsage(store, {
    list: () => live ? [{
      header, seq: events.length, inheritedEventCount: 0,
      async readEvents(from, to) {
        reads.push(from)
        return events.slice(from, to)
      },
    }] : [],
  })

  const [all, today] = await Promise.all([report(0), report(1)])
  assert.equal(closed, 1)
  assert.equal(all.totals.requests, 2)
  assert.equal(all.totals.outputTokens, 5)
  assert.equal(all.totals.cacheWriteTokens, 2)
  assert.equal(all.sessions.length, 2)
  assert.equal(all.days.length, 2)
  assert.equal(all.models[0].requests, 2)
  assert.equal(today.totals.requests, 1)
  assert.equal(today.hours.length, 1)
  assert.equal(today.recent[0].firstToken, 50)
  assert.ok(today.recent[0].speed! > 0)
  assert.equal(today.totals.costUsd, (5 * 0.3 + 2 * 0.006 + 2 * 1.2) / 1_000_000)
  assert.doesNotMatch(JSON.stringify(all) + usageCsv(all.recent), /private/)
  assert.equal((await report(7)).totals.requests, 2)
  assert.equal(closed, 1)
  assert.deepEqual(reads, [undefined])

  events.push({ type: 'llm/retry-started', seq: 4, time: now, data: { turn: 0, step: 0 } }, message(5, 7))
  const retry = await report(0)
  assert.deepEqual(reads, [undefined, 4])
  assert.equal(retry.totals.outputTokens, 12)
  assert.equal(retry.totals.requests, 3)
  live = false
  assert.deepEqual(await report(0), retry)
  assert.equal(closed, 2)

  revision = 'b'
  fail = true
  const partial = await report(0)
  assert.equal(partial.partial, 1)
  assert.equal(partial.totals.outputTokens, 12)
  assert.doesNotMatch(JSON.stringify(partial), /private/)
  assert.equal(closed, 3)
  fail = false
  fork.push(message(5, 10))
  const refreshed = await report(0)
  assert.equal(refreshed.partial, 0)
  assert.equal(refreshed.totals.outputTokens, 19)
  assert.equal(closed, 4)
  const personalOnly = createSessionUsage(store, { list: () => [] }, id => id === child.id)
  assert.equal((await personalOnly(0)).totals.requests, 2)
  assert.equal((await personalOnly(0)).sessions.length, 1)
})

test('usage CSV protects spreadsheet formulas and represents missing measurements as empty cells', () => {
  const csv = usageCsv([{
    model: '=BAD("value",1)', session: '  +10', time: 0, uncachedInputTokens: 1, outputTokens: 2,
    cacheReadTokens: 3, cacheWriteTokens: 4, speed: null, firstToken: null, costUsd: null,
  }])
  assert.equal(csv.split('\r\n')[1], `"1970-01-01T00:00:00.000Z","'  +10","'=BAD(""value"",1)",10,1,3,4,2,,,`)
})
