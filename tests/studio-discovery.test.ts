import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime, type LlmModelDiscoveryRequest } from '@deepseek-ai/dsh-llm'
import { guardModelDiscovery } from '../src/studio/host.ts'

test('native discovery validates drafts before delegating and restores the service on unload', async () => {
  const ctx = new Context()
  const runtime = new LlmRuntime(ctx)
  const calls: LlmModelDiscoveryRequest[] = []
  const { signal } = new AbortController()
  runtime.registerModelDiscovery('fixture', async (request, received) => {
    received?.throwIfAborted()
    assert.equal(received, signal)
    calls.push(request)
    return [{ id: 'model' }]
  })
  const original = runtime.discoverModels
  const dispose = guardModelDiscovery(ctx)
  for (const baseURL of ['http://remote.invalid/v1', 'https://user:pass@model.invalid', 'https://model.invalid/?k=v', 'https://model.invalid/#fragment']) {
    await assert.rejects(runtime.remoteDiscoverModels('fixture', { baseURL, apiKey: 'synthetic' }, signal), /远程模型请使用 HTTPS/)
  }
  assert.equal(calls.length, 0)

  const catalog = { provider: 'builtin' }
  const local = Object.freeze({ baseURL: 'http://127.0.0.1:1234/v1/', api: 'openai-completions' })
  const remote = { baseURL: 'https://model.invalid/v1', apiKey: 'synthetic' }
  for (const draft of [catalog, local, remote]) {
    assert.deepEqual(await ctx.llm.remoteDiscoverModels('fixture', draft, signal), [{ id: 'model' }])
  }
  assert.deepEqual(calls, [catalog, { ...local, baseURL: 'http://127.0.0.1:1234/v1' }, remote])
  const aborted = AbortSignal.abort(new Error('cancelled'))
  await assert.rejects(runtime.discoverModels('fixture', local, aborted), aborted.reason)
  await assert.rejects(runtime.discoverModels('missing', local), { code: 'NO_DISCOVERY' })
  await dispose()
  assert.equal(runtime.discoverModels, original)
  assert.equal(Object.hasOwn(runtime, 'discoverModels'), false)
})
