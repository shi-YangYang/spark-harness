import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { UsageLedger } from '../src/plugins/usage.ts'
import { formatPersona } from '../src/plugins/vendor/personal/format.ts'
import { totalTokens } from '../src/plugins/vendor/token/shared/model.ts'
import { costOf } from '../src/plugins/vendor/token/shared/pricing.ts'

test('work style text preserves SDK fields without interpreting arbitrary braces', () => {
  assert.equal(formatPersona('Hello {{model}}, {{nope}}'), 'Hello {{model}}, { {nope}}')
})

test('SDK usage replaces samples, counts retries and children and never exports message content', () => {
  const db = new DatabaseSync(':memory:')
  const ledger = new UsageLedger(db)
  ledger.markPeerSession('native-incoming')
  ledger.markPeerSession('native-incoming')
  assert.equal(new UsageLedger(db).isPeerSession('native-incoming'), true)
  assert.equal(ledger.isPeerSession('one'), false)
  const emit = ledger.observe('spark-test', 'personal')
  const time = Date.now()
  const message = (seq: number, outputTokens: number, sessionId = 'one', at = time) => emit({
    method: 'session.event', params: { sessionId, event: {
      seq, time: at, type: 'assistant/message', data: { turn: 1, step: 1, text: 'NOT_EXPORTED',
        usage: { inputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, outputTokens } },
    } },
  })
  message(1, 99)
  message(2, 1)
  message(2, 99)
  emit({ method: 'session.event', params: { sessionId: 'one', event: {
    seq: 3, time, type: 'llm/retry-started', data: { turn: 1, step: 1 },
  } } })
  message(4, 1)
  message(1, 1, 'child')
  message(1, 1, 'yesterday', time - 48 * 3600_000)
  const report = ledger.report(1)
  assert.equal(report.totals.requests, 3)
  assert.equal(report.recent.length, 3)
  assert.equal(report.sessions.length, 2)
  assert.equal(ledger.report(0).totals.requests, 4)
  assert.equal(totalTokens(report.totals), 30)
  assert.equal(costOf(report.totals, { currency: 'USD', input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }), 0.00003)
  assert.doesNotMatch(JSON.stringify(report), /NOT_EXPORTED/)
  assert.equal(ledger.report(0, 'peer').totals.requests, 0)
  const peer = ledger.observe('peer-model', 'peer')
  for (let seq = 0; seq <= 200; seq++) {
    peer({ method: 'session.event', params: { sessionId: 'private-peer-id', event: {
      seq, time, type: 'assistant/message', data: { turn: 0, step: seq, usage: { outputTokens: 1 } },
    } } })
  }
  assert.equal(new UsageLedger(db).isPeerSession('private-peer-id'), true)
  const responder = new UsageLedger(db).report(0, 'peer')
  assert.equal(responder.totals.requests, 201)
  assert.equal(responder.recent.length, 201)
  assert.equal(responder.sessions.length, 1)
  assert.equal(responder.models[0].label, 'peer-model')
  assert.equal(responder.totals.unpriced, 201)
  assert.equal(responder.totals.costUsd, null)
  assert.doesNotMatch(JSON.stringify(responder), /private-peer-id|spark-test/)
  db.close()
})
