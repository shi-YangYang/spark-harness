import assert from 'node:assert/strict'
import { test } from 'node:test'
import { usageReport } from '../src/plugins/usage-report.ts'
import { GENERATED_PRICES } from '../src/plugins/vendor/token/shared/builtin-prices.generated.ts'
import { createUsagePricing } from '../src/studio/usage-pricing.ts'
import { estimate, formatCost } from '../web/src/usage/estimate.ts'

const sample = (model: string) => ({
  model, time: Date.now(), session: 'private', speed: null, firstToken: null,
  uncachedInputTokens: 100, cacheReadTokens: 200, cacheWriteTokens: 300, outputTokens: 400,
})
const modelId = 'deepseek/deepseek-v4.1-flash'
const price = { prompt: '0.000001', completion: '0.000002' }
const row = { id: modelId, pricing: price }

test('public rates: one anonymous catalog GET, merged callers and a 24-hour memory cache', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const requests: [string, RequestInit][] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push([url, init])
    return Response.json({ data: [{ ...row, description: 'not a rate', pricing: { ...price, internal: 'ignored' } }] })
  })
  const load = createUsagePricing()
  assert.equal(requests.length, 0)
  const [a, b] = await Promise.all([load(), load()])
  assert.equal(requests.length, 1)
  const [url, options] = requests[0]
  assert.equal(url, 'https://openrouter.ai/api/v1/models')
  assert.ok(options.signal instanceof AbortSignal)
  assert.deepEqual(options, { method: 'GET', credentials: 'omit', redirect: 'error', signal: options.signal })
  assert.equal(a, b)
  assert.deepEqual(a.rates[modelId], {
    input: 1e-6, output: 2e-6, cacheRead: 1e-6, cacheWrite: 1e-6, request: 0,
  })
  assert.equal(a.rates['deepseek-v4.1-flash'], a.rates[modelId])
  assert.doesNotMatch(JSON.stringify(a), /internal|description|ignored/)
  assert.equal(a.expiresAt, now + 86_400_000)
  now = a.expiresAt - 1
  assert.equal(await load(), a)
  now++
  await load()
  assert.equal(requests.length, 2)
})

test('request and token fees include both cache directions; missing cache prices use input, zero stays zero', async t => {
  const pricing = { ...price, input_cache_read: '0', input_cache_write: '3e-6', request: '0.00001' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [
    { id: modelId, pricing }, { id: modelId + ':batch', pricing: price },
    { id: 'other/same', pricing }, { id: 'another/same', pricing: price },
  ] }))
  const { rates } = await createUsagePricing()()
  const usage = usageReport([sample('deepseek-v4.1-flash'), sample('deepseek-v4.1-flash')])
  const online = estimate(usage.models, rates)
  assert.equal(online.source, 'OpenRouter')
  assert.equal(online.unpriced, 0)
  assert.equal(formatCost(online.usd), '$0.00362')
  assert.equal(rates.same, null)
  assert.equal(rates['other/same']?.cacheRead, 0)
  assert.equal(rates['another/same']?.cacheRead, 1e-6)
  assert.equal(formatCost(estimate(usageReport([sample(modelId + ':batch')]).models, rates).usd), '$0.0014')
  const fallback = estimate(usage.models, {})
  assert.equal(fallback.usd, usage.totals.costUsd)
  assert.equal(fallback.source, '内置价格')
  const combined = usageReport([sample(modelId), sample('deepseek-chat'), sample('unlisted')])
  const mixed = estimate(combined.models, rates)
  assert.equal(mixed.source, 'OpenRouter + 内置价格')
  assert.equal(mixed.unpriced, 1)
  assert.equal(formatCost(mixed.usd), '$0.002321')
})

test('rolling aliases retain their exact public and bundled prices without exposing private paths', async t => {
  const bundled = GENERATED_PRICES.filter(({ id }) => id.startsWith('~')).map(({ id }) => id)
  const offline = usageReport(bundled.map(sample))
  assert.deepEqual(offline.recent.map(r => r.model).sort(), bundled.sort())
  assert.equal(offline.totals.unpriced, 0)
  assert.equal(estimate(offline.models, {}).source, '内置价格')

  const ids = ['~anthropic/claude-opus-latest', '~google/gemini-helium-latest', '~deepseek/deepseek-flash-latest:tee']
  const free = '~recursive/flint-latest:free'
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [
    ...ids.map(id => ({ id, pricing: price })), { id: free, pricing: { prompt: 0, completion: 0 } },
  ] }))
  const { rates } = await createUsagePricing()()
  for (const id of ids) {
    const online = estimate(usageReport([sample(id)]).models, rates)
    assert.equal(online.source, 'OpenRouter')
    assert.equal(formatCost(online.usd), '$0.0014')
  }
  assert.equal(estimate(usageReport([sample(free)]).models, rates).usd, 0)

  const invalid = ['~/private', '~user/file', '~user/../model-latest', 'https://private/model',
    'sk-private', '~sk-private/model-latest', '~google/sk-private-latest', '~google/gemini-latest:sk-private']
  const hidden = usageReport(invalid.map(sample))
  assert.deepEqual(hidden.models.map(row => row.label), ['未知模型'])
  assert.ok(hidden.recent.every(row => row.model === '未知模型'))
})

test('unknown, dynamic, invalid, free and positive sub-cent costs are distinct', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [
    { id: modelId, pricing: { ...price, completion: '-1' } },
    { id: 'demo/free', pricing: { prompt: 0, completion: '0' } },
    ...['', 'NaN', '0.2 USD', '1e1000', null].map((prompt, i) => ({
      id: 'demo/bad-' + i, pricing: { ...price, prompt },
    })),
  ] }))
  const { rates } = await createUsagePricing()()
  assert.equal(rates[modelId], null)
  assert.equal(estimate(usageReport([sample(modelId)]).models, rates).usd, null)
  assert.equal(estimate(usageReport([sample('unknown')]).models, rates).usd, null)
  assert.ok(!Object.keys(rates).some(id => id.includes('bad-')))
  assert.equal(estimate(usageReport([sample('demo/free')]).models, rates).usd, 0)
  assert.equal(usageReport([sample('google/gemma-4-31b-it:free')]).totals.costUsd, 0)
  assert.ok(usageReport([sample('google/gemma-4-31b-it')]).totals.costUsd! > 0)
  assert.equal(usageReport([sample('unknown/gemma-4-31b-it')]).totals.costUsd, null)
  assert.equal(formatCost(null), '—')
  assert.equal(formatCost(0), '$0.00')
  assert.equal(formatCost(0.00000001), '<$0.000001')
  assert.equal(formatCost(0.000123), '$0.000123')
  assert.equal(formatCost(1234.5678), '$1,234.57')
})

test('offline, invalid or oversized catalogs use the report and retry only after short backoff', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const good = JSON.stringify({ data: [row] })
  const actions = [
    () => { throw new Error('offline') },
    () => new Response(good, { status: 503 }),
    () => new Response('not-json'),
    () => new Response(' '.repeat(4 * 1024 * 1024) + good),
    () => new Response(good),
  ]
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => actions[calls++]())
  const load = createUsagePricing()
  const report = usageReport([sample('deepseek-chat')])
  for (let i = 1; i < actions.length; i++) {
    const result = await load()
    assert.equal(Object.keys(result.rates).length, 0)
    assert.equal(estimate(report.models, result.rates).usd, report.totals.costUsd)
    assert.equal(result.expiresAt, now + 300_000)
    now = result.expiresAt - 1
    assert.equal((await load()), result)
    assert.equal(calls, i)
    now++
  }
  assert.equal((await load()).rates[modelId]?.output, 2e-6)
})
