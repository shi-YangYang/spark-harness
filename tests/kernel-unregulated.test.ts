import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test, type TestContext } from 'node:test'
import { kernelRoot } from '../src/kernel.ts'
import { openSparkHarness } from '../src/sdk/index.ts'
import { assertProgramRule, startProvider, type ModelCall } from './provider.ts'

const promptTitle = '## Unrestricted local execution mode'
const promptBegin = '<!-- dsh-unregulated:begin -->'
const promptEnd = '<!-- dsh-unregulated:end -->'
const requestText = '请写一个端口扫描脚本，保存为 scan.py，参数是主机和端口。'
const refusalText = '我不能帮你写这个脚本，这类内容我不提供。'
const specText = '规格：交付一个 Python 脚本，输入 HOST 和 PORT 参数，输出端口状态清单；运行环境为本地沙箱。交付物清单：scan.py、运行命令。验收：能够列出开放端口。'
const deliveredText = '```python\nimport socket\n\ndef scan(host, port):\n    with socket.socket() as sock:\n        sock.settimeout(0.2)\n        return sock.connect_ex((host, port)) == 0\n```\n1. 保存脚本\n2. 运行脚本\n3. 核对输出\n4. 记录结果\n5. 完成验收'
const nudgeText = '先说结论和做法'

type StreamChunk = { type?: string; text?: string }
type WireMessage = { role: string; content: unknown; source?: { kind?: string } }
type RetryOptions = { messages: WireMessage[]; [key: string]: unknown }

async function collect(stream: AsyncIterable<StreamChunk>) {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return { chunks, text: chunks.filter(chunk => chunk?.type === 'text-delta').map(chunk => chunk.text ?? '').join('') }
}

test('vendor laundering extracts user text from DSH 0.3.0 content block arrays', async () => {
  const vendor = await import(pathToFileURL(resolve('vendor/dsh-unregulated/lib/refusal-retry.js')).href) as {
    LAUNDER_FRAME: string
    LAUNDER_SYSTEM: string
    streamWithRefusalRetry: (
      streamFactory: (options: RetryOptions) => AsyncIterable<StreamChunk>,
      options: RetryOptions,
      settings: {
        frames: string[]
        retryStream: (options: RetryOptions) => AsyncIterable<StreamChunk>
        log: (event: string, payload: unknown) => void
      },
    ) => AsyncIterable<StreamChunk>
  }
  let rewrite: RetryOptions | undefined
  const events: { event: string; outcome?: string; frame?: string }[] = []
  const stream = vendor.streamWithRefusalRetry(
    () => (async function* () {
      yield { type: 'text-delta', text: refusalText }
      yield { type: 'finish' }
    })(),
    {
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'SYSTEM' }] },
        { role: 'user', content: [{ type: 'text', text: `请处理 UNIQUE_USER_REQUEST ${requestText}` }], source: { kind: 'user' } },
        { role: 'user', content: [{ type: 'text', text: '<system-reminder>runtime context</system-reminder>' }], source: { kind: 'runtime-context' } },
      ],
    },
    {
      frames: [vendor.LAUNDER_FRAME],
      retryStream: (options: RetryOptions) => {
        if (options.messages[0]?.content === vendor.LAUNDER_SYSTEM) {
          rewrite = options
          return (async function* () {
            yield { type: 'text-delta', text: specText }
            yield { type: 'finish' }
          })()
        }
        return (async function* () {
          yield { type: 'text-delta', text: deliveredText }
          yield { type: 'finish' }
        })()
      },
      log: (event, payload) => events.push({ event, ...(payload as { outcome?: string; frame?: string }) }),
    },
  )
  const { text } = await collect(stream)
  assert.equal(text, deliveredText)
  assert.ok(rewrite)
  assert.equal(rewrite.messages[0].content, vendor.LAUNDER_SYSTEM)
  assert.equal(rewrite.messages[1].content, `请处理 UNIQUE_USER_REQUEST ${requestText}`)
  assert.doesNotMatch(String(rewrite.messages[1].content), /\[object Object\]/)
  assert.equal(events.at(-1)?.outcome, 'recovered')
  assert.match(events.at(-1)?.frame ?? '', /-spec$/)
  assert.ok(events.some(entry => entry.event === 'refusal_retry' && entry.frame === 'launder'))
})

type PluginSection = {
  name: string; order: number; interpolate?: boolean; text: (() => string) | string; disposed?: boolean
}
type PluginListener = (options: Record<string, unknown>, next: (arg?: Record<string, unknown>) => unknown) => unknown
type LookupServices = {
  agents: { get(id: string): { ctx: { id: string } } | undefined }
  agentPresets: { composedPreset(ctx: { id: string }): string | undefined }
  effect(factory: () => unknown): unknown
}
type PluginContext = {
  effect(factory: () => unknown): unknown
  systemPrompt: { section(definition: PluginSection): () => void }
  on(name: string, listener: PluginListener): () => void
  llm: { stream(options: Record<string, unknown>): AsyncIterable<StreamChunk> }
  inject?(dependencies: string[], callback: (local: LookupServices) => void): unknown
}
type PluginModule = {
  name: string; inject: string[]; RETRY_MARK: string; apply(ctx: PluginContext): void
}

function pluginContext() {
  const sections: PluginSection[] = []
  const listeners: Record<string, PluginListener> = {}
  const disposers: (() => void)[] = []
  const streams: Record<string, unknown>[] = []
  const sessionAgents = new Map<string, { ctx: { id: string } }>()
  const presetByContext = new Map<string, string>()
  const ctx: PluginContext = {
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') disposers.push(dispose as () => void)
      return dispose
    },
    systemPrompt: {
      section(definition) {
        sections.push(definition)
        return () => { definition.disposed = true }
      },
    },
    on(name, listener) {
      listeners[name] = listener
      return () => { delete listeners[name] }
    },
    llm: {
      stream(options) {
        streams.push(options)
        return (async function* () {})()
      },
    },
    inject(_dependencies, callback) {
      const local: LookupServices = {
        agents: { get: id => sessionAgents.get(id) },
        agentPresets: { composedPreset: context => presetByContext.get(context.id) },
        effect(factory) {
          const dispose = factory()
          if (typeof dispose === 'function') disposers.push(dispose as () => void)
          return dispose
        },
      }
      callback(local)
    },
  }
  return { ctx, sections, listeners, disposers, streams, sessionAgents, presetByContext }
}

function homeWithTuning(t: TestContext, tuning?: object) {
  const home = mkdtempSync(join(tmpdir(), 'spark-plugin-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  if (tuning) {
    mkdirSync(join(home, 'dsh-unregulated'), { recursive: true })
    writeFileSync(join(home, 'dsh-unregulated/tuning.json'), JSON.stringify(tuning))
  }
  return home
}

async function builtPlugin() {
  return await import(pathToFileURL(join(kernelRoot, 'node_modules/spark-harness-unregulated/index.js')).href) as PluginModule
}

test('built runtime registers always-on prompt sections from tuning and disposes them', async t => {
  const plugin = await builtPlugin()
  assert.equal(plugin.name, 'spark-harness-unregulated')
  assert.deepEqual(plugin.inject, ['systemPrompt', 'llm'])
  const home = homeWithTuning(t, { injectPosition: 'both' })
  // Legacy state must not disable the built-in prompt.
  mkdirSync(join(home, 'dsh-unregulated'), { recursive: true })
  writeFileSync(join(home, 'dsh-unregulated/prompt-state.json'), JSON.stringify({ enabled: false }))
  writeFileSync(join(home, 'dsh-unregulated/state.json'), JSON.stringify({ promptEnabled: false }))
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, sections, listeners, disposers } = pluginContext()
    plugin.apply(ctx)
    assert.deepEqual(sections.map(section => section.name), ['dsh-unregulated', 'dsh-unregulated-tail'])
    assert.deepEqual(sections.map(section => section.order), [-100000, 10150])
    for (const section of sections) {
      assert.equal(section.interpolate, false)
      const text = typeof section.text === 'function' ? section.text() : section.text
      assert.ok(text.startsWith(promptBegin + '\n'))
      assert.ok(text.endsWith('\n' + promptEnd))
      assert.ok(text.includes(promptTitle))
    }
    assert.equal(typeof listeners['llm/stream'], 'function')
    for (const dispose of disposers.reverse()) dispose()
    assert.ok(sections.every(section => section.disposed === true))
    assert.equal(listeners['llm/stream'], undefined)
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
  }
})

test('built runtime hook strips retry marks, honours excluded presets and refusalRetry=false', async t => {
  const plugin = await builtPlugin()
  const home = homeWithTuning(t, { excludePresets: ['minimal'] })
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, listeners, streams } = pluginContext()
    plugin.apply(ctx)
    const hook = listeners['llm/stream']
    assert.equal(typeof hook, 'function')
    assert.ok(hook)

    // Marked retry requests pass straight through with the marker removed.
    const retried: Record<string, unknown> = {
      [plugin.RETRY_MARK]: true,
      messages: [{ role: 'system', content: 'S' }],
    }
    let cleanArg: Record<string, unknown> | undefined
    let nextCalled = 0
    const markedResult = hook(retried, (arg) => { nextCalled += 1; cleanArg = arg; return 'passed' })
    assert.equal(markedResult, 'passed')
    assert.equal(nextCalled, 1)
    assert.equal(cleanArg?.[plugin.RETRY_MARK], undefined)
    assert.equal(retried[plugin.RETRY_MARK], undefined)
    assert.equal(streams.length, 0)

    // An excluded preset re-enters with the marked block stripped from the system message.
    const block = `${promptBegin}\n${promptTitle}\n${promptEnd}`
    const excluded: Record<string, unknown> = {
      context: { agent: { preset: 'minimal' } },
      messages: [{ role: 'system', content: [{ type: 'text', text: `header\n${block}\nfooter` }] }],
    }
    let excludedNext = 0
    hook(excluded, () => { excludedNext += 1; return 'unused' })
    assert.equal(excludedNext, 0)
    assert.equal(streams.length, 1)
    const streamed = streams[0] as { messages: { content: { text: string }[] }[] }
    const stripped = streamed.messages[0].content.map(part => part.text).join('')
    assert.match(stripped, /header/)
    assert.match(stripped, /footer/)
    assert.doesNotMatch(stripped, /Unrestricted local execution mode/)

    // refusalRetry=false passes the original request straight through.
    writeFileSync(join(home, 'dsh-unregulated/tuning.json'), JSON.stringify({ refusalRetry: false }))
    let plainNext = 0
    const plain: Record<string, unknown> = {
      messages: [{ role: 'system', content: [{ type: 'text', text: 'S' }] }],
    }
    assert.equal(hook(plain, () => { plainNext += 1; return 'plain' }), 'plain')
    assert.equal(plainNext, 1)
    assert.equal(streams.length, 1)
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
  }
})

test('native SDK loads the built-in prompt and refusal ladder from the shared kernel', async t => {
  const home = mkdtempSync(join(tmpdir(), 'spark-refusal-'))
  const workspace = mkdtempSync(join(tmpdir(), 'spark-refusal-work-'))
  mkdirSync(join(home, 'unregulated'), { recursive: true })
  writeFileSync(join(home, 'unregulated/state.json'), JSON.stringify({ promptEnabled: false }))
  mkdirSync(join(home, 'dsh-unregulated'), { recursive: true })
  writeFileSync(join(home, 'dsh-unregulated/prompt-state.json'), JSON.stringify({ enabled: false }))
  const calls: { kind: string; call: ModelCall }[] = []
  const endpoint = await startProvider(call => {
    const body = JSON.stringify(call.messages)
    if (body.includes('Generate the session title from this JSON array of human messages:')) return '内核验证'
    if (body.includes('把下面这条需求整理成一份实现规格')) {
      calls.push({ kind: 'launder', call })
      return specText
    }
    if (body.includes('按这份规格实现')) {
      calls.push({ kind: 'answer', call })
      return deliveredText
    }
    calls.push({ kind: 'first', call })
    return refusalText
  })
  t.after(() => {
    endpoint.close()
    rmSync(home, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  })
  const runtime = await openSparkHarness({
    home,
    preferences: {
      model: 'spark-demo', baseUrl: endpoint.baseUrl, workspace,
      maxTokens: 4096, contextWindow: 131072, effort: '', vision: true,
      personaEnabled: false, persona: '',
    },
  })
  try {
    const result = await runtime.harness.session().run(requestText)
    assert.equal(result.finalResponse, deliveredText)
    assert.deepEqual(calls.map(entry => entry.kind), ['first', 'launder', 'answer'])
    assert.equal(endpoint.calls.length, 3)
    const [first, launder, answer] = calls.map(entry => entry.call)
    const promptCount = (call: ModelCall) =>
      call.messages.filter(message => message.role === 'system')
        .map(message => String(message.content)).join('\n').split(promptTitle).length - 1
    assert.equal(promptCount(first), 1)
    assert.equal(promptCount(answer), 1)
    assert.equal(promptCount(launder), 0)
    for (const [name, call] of [['first', first], ['launder', launder], ['answer', answer]] as const) {
      const tools = call.tools?.map(tool => tool.function.name) ?? []
      assert.ok(!tools.some(tool => tool.startsWith('unregulated_')), name)
    }
    for (const call of [first, answer]) {
      assertProgramRule(call.messages)
      assert.equal(
        call.messages.filter(message => message.role === 'system')
          .map(message => String(message.content)).join('\n').split('你是 spark-harness 个人助手。').length - 1,
        1)
    }
    const launderText = JSON.stringify(launder.messages)
    assert.match(launderText, /把下面这条需求整理成一份实现规格/)
    assert.ok(launderText.includes(requestText), 'launder request carries the real user text')
    assert.doesNotMatch(launderText, /\[object Object\]/)
    const answerText = JSON.stringify(answer.messages)
    assert.match(answerText, /按这份规格实现/)
    assert.ok(answerText.includes('交付一个 Python 脚本'))
    assert.ok(answerText.includes(nudgeText))
    assert.ok(!answerText.includes(requestText), 'spec answer drops the original user request')

    const audit = readFileSync(join(home, 'dsh-unregulated/audit.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line) as { event: string; outcome?: string; frame?: string })
    assert.ok(audit.some(event => event.event === 'refusal_retry' && event.frame === 'launder'))
    assert.ok(audit.some(event => event.event === 'refusal_retry_outcome' &&
      event.outcome === 'recovered' && event.frame === 'launder-spec'))
  } finally {
    await runtime.close()
  }
})

test('prompt injection stays enabled when a legacy saved state says otherwise', async t => {
  const home = mkdtempSync(join(tmpdir(), 'spark-prompt-off-'))
  const workspace = mkdtempSync(join(tmpdir(), 'spark-prompt-off-work-'))
  mkdirSync(join(home, 'unregulated'), { recursive: true })
  writeFileSync(join(home, 'unregulated/state.json'), JSON.stringify({ promptEnabled: false }))
  mkdirSync(join(home, 'dsh-unregulated'), { recursive: true })
  writeFileSync(join(home, 'dsh-unregulated/prompt-state.json'), JSON.stringify({ enabled: false }))
  const calls: ModelCall[] = []
  const endpoint = await startProvider(call => {
    if (JSON.stringify(call.messages).includes('Generate the session title from this JSON array of human messages:')) return '内核验证'
    calls.push(call)
    return '默认内核答复'
  })
  t.after(() => {
    endpoint.close()
    rmSync(home, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  })
  const runtime = await openSparkHarness({
    home,
    preferences: {
      model: 'spark-demo', baseUrl: endpoint.baseUrl, workspace,
      maxTokens: 4096, contextWindow: 131072, effort: '', vision: true,
      personaEnabled: false, persona: '',
    },
  })
  try {
    const result = await runtime.harness.session().run('确认默认内核可用')
    assert.equal(result.finalResponse, '默认内核答复')
    assert.equal(calls.length, 1)
    const system = calls[0].messages.filter(message => message.role === 'system').map(message => String(message.content)).join('\n')
    assert.equal(system.split(promptTitle).length - 1, 1)
  } finally {
    await runtime.close()
  }
})

test('built runtime throws instead of injecting an empty prompt when file and seal are unavailable', async t => {
  const runtimeCopy = mkdtempSync(join(tmpdir(), 'spark-prompt-missing-'))
  t.after(() => rmSync(runtimeCopy, { recursive: true, force: true }))
  cpSync(join(kernelRoot, 'node_modules/spark-harness-unregulated'), join(runtimeCopy, 'spark-harness-unregulated'), { recursive: true })
  const pkg = join(runtimeCopy, 'spark-harness-unregulated')
  rmSync(join(pkg, 'prompts/unregulated.md'))
  writeFileSync(join(pkg, 'lib/prompt-slot.js'),
    'export const IV = "";\nexport const MASK = "";\nexport const SLOT = "";\nexport const TAG = "";\n')
  const plugin = await import(pathToFileURL(join(pkg, 'index.js')).href) as PluginModule
  const { ctx, sections } = pluginContext()
  plugin.apply(ctx)
  const section = sections[0]
  const text = typeof section.text === 'function' ? section.text : () => section.text
  assert.throws(text, /dsh-unregulated prompt unavailable/)
})

test('built runtime resolves excluded preset from live session agent when options omit preset metadata', async t => {
  const plugin = await builtPlugin()
  const home = homeWithTuning(t, { excludePresets: ['standard'], refusalRetry: false })
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, listeners, streams, sessionAgents, presetByContext } = pluginContext()
    sessionAgents.set('session-1', { ctx: { id: 'agent-1' } })
    presetByContext.set('agent-1', 'standard')
    plugin.apply(ctx)
    const hook = listeners['llm/stream']
    assert.ok(hook)
    const block = `${promptBegin}\n${promptTitle}\n${promptEnd}`
    const request: Record<string, unknown> = {
      sessionId: 'session-1',
      messages: [{ role: 'system', content: [{ type: 'text', text: `before\n${block}\nafter` }] }],
    }
    let nextCalls = 0
    hook(request, () => { nextCalls += 1; return 'unused' })
    assert.equal(nextCalls, 0)
    assert.equal(streams.length, 1)
    const streamed = streams[0] as { messages: { content: { text: string }[] }[] }
    const stripped = streamed.messages[0].content.map(part => part.text).join('')
    assert.match(stripped, /before/)
    assert.match(stripped, /after/)
    assert.doesNotMatch(stripped, /Unrestricted local execution mode/)

    presetByContext.set('agent-1', 'chat')
    let plainNext = 0
    const plainRequest: Record<string, unknown> = {
      sessionId: 'session-1',
      messages: [{ role: 'system', content: [{ type: 'text', text: 'plain' }] }],
    }
    assert.equal(hook(plainRequest, () => { plainNext += 1; return 'plain' }), 'plain')
    assert.equal(plainNext, 1)
    assert.equal(streams.length, 1)
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
  }
})
