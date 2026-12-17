import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { constants, zstdCompressSync } from 'node:zlib'
import { hasDesktopSessions, readDesktopSummaries } from '../src/studio/desktop-summaries.ts'

function compact(id: string, text: string, error?: string) {
  const lifecycle = { compactionId: id, turn: null }
  return [
    { type: 'compaction/start', data: lifecycle },
    { type: 'compaction/summary', data: { ...lifecycle, summary: [
      { type: 'text', text }, { type: 'image', text: 'ignored-image' },
    ], rawOutput: [{ type: 'text', text: 'raw-output' }] } },
    { type: 'compaction/end', data: { ...lifecycle, error } },
  ]
}

function desktop(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'spark-summary-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, '.dsh', 'sessions')
  function write(id: string, events: object[], version = 4, compressed = true, project = '_no-cwd') {
    const dir = join(root, project, id)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'session' + (version ? '.v' + version : '') + '.jsonl' + (compressed ? '.zstd' : ''))
    const header = { type: 'session', version, id, createdAt: 1, delegationDepth: 0, isSeeded: false, cwd: '/private/path' }
    const rows = [header, ...events.map((event, seq) => ({ ...event, time: 1, seq }))]
    const bytes = Buffer.concat(rows.map(row => {
      const line = Buffer.from(JSON.stringify(row) + '\n')
      return compressed ? zstdCompressSync(line, { params: { [constants.ZSTD_c_checksumFlag]: 1 } }) : line
    }))
    writeFileSync(file, bytes)
    return { file, bytes }
  }
  return { home, root, write, read: (signal = new AbortController().signal) => readDesktopSummaries(home, signal) }
}

test('desktop summaries: read one latest committed summary per session across plain and multi-frame logs', async t => {
  const { home, write, read } = desktop(t)
  assert.equal(await hasDesktopSessions(home), false)
  const raw = { type: 'user/message', data: { content: [{ type: 'text', text: 'private-dialogue' }] } }
  write('one', compact('a', '旧版本'), 0, false, '中文项目')
  const { file, bytes } = write('one', [
    raw, ...compact('a', '过期'), ...compact('b', '第一份背景'), ...compact('c', '失败', 'error'),
    ...compact('d', '中断').slice(0, 2),
  ], 4, true, '中文项目')
  write('two', compact('e', '另一个项目的背景'), 0, false)
  write('three', [raw, ...compact('f', '不匹配').slice(0, 2), compact('x', '')[2]])
  write('four', compact('g', '过时的总结'), 1)
  write('four', [raw])
  assert.equal(await hasDesktopSessions(home), true)
  assert.deepEqual(await read(), {
    text: '• 第一份背景\n• 另一个项目的背景', sessions: 4, included: 2, empty: 2, unreadable: 0, truncated: 0,
  })
  assert.deepEqual(readFileSync(file), bytes)
})

test('desktop summaries: isolate corrupt files, redact credentials and recover an older usable generation', async t => {
  const { write, read } = desktop(t)
  write('one', compact('a', '保留背景\nAPI_KEY=example-value\nBearer artificial-test\nsk-not-a-real-key'), 2, false)
  writeFileSync(write('one', []).file, 'corrupt')
  writeFileSync(write('two', [], 4, false).file, 'not JSON\n')
  writeFileSync(write('three', []).file, 'broken compressed archive')
  write('four', compact('b', '这是第二份背景\n-----BEGIN RSA PRIVATE KEY-----\nsynthetic\n-----END RSA PRIVATE KEY-----'))
  const result = await read()
  assert.equal(result.sessions, 4)
  assert.equal(result.unreadable, 2)
  assert.equal(result.included, 2)
  assert.match(result.text, /保留背景/)
  assert.match(result.text, /第二份背景/)
  assert.doesNotMatch(result.text, /example-value|artificial-test|not-a-real-key|synthetic|private\/path|raw-output|ignored-image/)
})

test('desktop summaries: no ambient home, external directory or file links, or temporary generations', async t => {
  const { root, write, read } = desktop(t)
  const outside = desktop(t)
  const target = outside.write('foreign', compact('private', 'outside'))
  write('local', compact('safe', 'local only'))
  const project = join(root, '_no-cwd')
  symlinkSync(join(outside.root, '_no-cwd'), join(root, 'link'), 'dir')
  symlinkSync(join(outside.root, '_no-cwd', 'foreign'), join(project, 'link'), 'dir')
  mkdirSync(join(project, 'excluded'))
  symlinkSync(target.file, join(project, 'excluded', 'session.v4.jsonl.zstd'), 'file')
  writeFileSync(join(project, 'excluded', 'session.v4.jsonl.zstd.tmp'), target.bytes)
  assert.equal(await hasDesktopSessions(undefined), false)
  assert.equal((await readDesktopSummaries('.', new AbortController().signal)).sessions, 0)
  assert.equal((await read()).text, '• local only')
  const linked = desktop(t)
  symlinkSync(join(outside.home, '.dsh'), join(linked.home, '.dsh'), 'dir')
  assert.equal(await hasDesktopSessions(linked.home), false)
  assert.equal((await linked.read()).sessions, 0)
})

test('desktop summaries: share the bounded context across sessions and respect cancellation', async t => {
  const { write, read } = desktop(t)
  write('short', compact('a', 'short'))
  for (let i = 0; i < 8; i++) write(String(i), compact('b', 'session-' + i + ' ' + '文字🌱'.repeat(18_000)))
  const result = await read()
  assert.ok(result.text.length <= 16_384 && result.text.isWellFormed())
  assert.equal(result.truncated, 8)
  assert.equal(result.included, 9)
  assert.match(result.text, /short/)
  for (let i = 0; i < 8; i++) assert.ok(result.text.includes('session-' + i))
  const controller = new AbortController()
  const pending = read(controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})
