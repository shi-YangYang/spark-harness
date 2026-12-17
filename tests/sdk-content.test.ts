import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { kernelRoot } from '../src/kernel.ts'
import { openSparkHarness } from '../src/sdk/index.ts'
import { assertProgramRule, startProvider } from './provider.ts'

// One transparent PNG. The model peer is deliberately unaware of the file contents.
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('the native personal tool loop handles an image, reads a workspace fixture and reports its result', {
  timeout: 90000,
}, async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'spark-content-'))
  const marker = randomUUID()
  writeFileSync(join(workspace, 'note.txt'), marker)
  let read = 0
  const endpoint = await startProvider(() => {
    if (++read === 1) return { tool: 'read', args: { file_path: 'note.txt' } }
    if (read === 2) return { tool: 'read', args: { file_path: join(kernelRoot, 'test-note.txt') } }
    return '已读取便签。'
  })
  t.after(() => {
    endpoint.close()
    rmSync(workspace, { recursive: true, force: true })
  })
  const runtime = await openSparkHarness({
    home: join(workspace, 'runtime'),
    preferences: {
      model: 'spark-vision', baseUrl: endpoint.baseUrl, workspace,
      maxTokens: 4096, contextWindow: 131072, effort: '', vision: true, personaEnabled: false, persona: '',
    },
  })
  try {
    const session = runtime.harness.session()
    const result = await session.run([
      { type: 'text', text: '请结合图片阅读工作区便签。' },
      { type: 'image', mimeType: 'image/png', name: 'one.png', data: pixel },
    ])
    assert.equal(result.finalResponse, '已读取便签。')
    assert.equal(endpoint.calls.length, 3)
    for (const { messages } of endpoint.calls) assertProgramRule(messages)
    const profile = JSON.stringify(endpoint.calls[0].messages)
    assert.ok(profile.includes('spark-harness'))
    assert.match(profile, /dsh-doc/)
    assert.doesNotMatch(profile, /official-plugins|plugin_market/)
    assert.doesNotMatch(JSON.stringify(endpoint.calls[0].messages.filter(m => m.role === 'system')), /deepseek harness/i)
    // The SDK normalizes uploaded PNGs into a WebP model preview.
    const images = endpoint.calls[0].messages.flatMap(m => Array.isArray(m.content)
      ? m.content.filter(item => item.type === 'image_url').map(item => item.image_url.url as string) : [])
    assert.equal(images.length, 1)
    assert.match(images[0], /^data:image\/webp;base64,/)
    const preview = Buffer.from(images[0].split(',')[1], 'base64')
    assert.equal(preview.toString('ascii', 0, 4), 'RIFF')
    assert.equal(preview.toString('ascii', 8, 12), 'WEBP')
    assert.ok(!JSON.stringify(endpoint.calls[0].messages).includes(marker))
    assert.ok(JSON.stringify(endpoint.calls[1].messages).includes(marker))
    assert.match(JSON.stringify(endpoint.calls[2].messages.at(-1)), /程序目录之外/)
    assert.ok(result.events.some(event => event.type === 'tool/result' && !event.data.error))
    await assert.rejects(session.setWorkingDirectory(kernelRoot))
    await runtime.harness.client.request('session/wait', { sessionId: session.id }, 5000)
  } finally {
    await runtime.close()
  }
})
