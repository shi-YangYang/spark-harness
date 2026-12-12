import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import TextToSpeech from '@deepseek-ai/dsh-text-to-speech'
import { localSpeech } from '../src/studio/local-speech.ts'

async function collect(stream: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

test('local read-aloud respects a custom speech provider', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(TextToSpeech, { defaultProvider: 'my-provider' })
  await localSpeech(ctx)
  assert.deepEqual(ctx.textToSpeech.snapshot(), { selected: 'my-provider', providers: [] })
})

test('opt-in macOS read-aloud returns PCM, not playback or embedded speech commands', {
  skip: process.platform !== 'darwin',
}, async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(TextToSpeech, { defaultProvider: 'deepseek-tts' })
  await ctx.inject(['textToSpeech'], localSpeech)
  const service = ctx.textToSpeech
  const [provider] = service.snapshot().providers
  assert.equal(provider.location, 'host-local')
  assert.equal(provider.voice, 'macOS')
  assert.equal(provider.audio.encoding, 'pcm-s16le')
  const spec = service.resolve({ text: 'Read aloud. [[slnc 30000]]' })
  const audio = await collect(service.synthesize(spec, new AbortController().signal))
  assert.ok(audio.length > 0 && audio.length < provider.audio.sampleRate * 2 * 30)
  assert.equal(audio.length % 2, 0)
  assert.notEqual(audio.toString('ascii', 0, 4), 'RIFF')
  const cancel = new AbortController()
  const pending = collect(service.synthesize(spec, cancel.signal))
  cancel.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})
