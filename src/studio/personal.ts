import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { UsageLedger } from '../plugins/usage.ts'
import { openRuntime } from '../sdk/runtime.ts'
import type { RunResult, SdkPromptContentBlock } from '../sdk/index.ts'
import type { StudioApi } from '../shared/studio.ts'
import { TeamError, type PendingMessage } from '../shared/team.ts'
import { History, type SessionRecord } from './history.ts'
import { Settings, requireWorkspace } from './settings.ts'
import { Turn } from './turn.ts'

type Runtime = Awaited<ReturnType<typeof openRuntime>>
type Input = StudioApi['run'][0]
const busy = () => new TeamError(409, 'busy', '请先完成或停止当前对话')
const inactive = () => new TeamError(409, 'inactive', '没有正在运行的请求')

function outcome(result: RunResult): ['assistant' | 'error', string] {
  const { finishReason, finalResponse } = result
  if (finishReason === 'completed') {
    if (finalResponse.trim()) return ['assistant', finalResponse]
    if (result.events.some(e => e.type === 'command/done')) return ['assistant', '命令已完成']
    return ['error', '模型没有返回文字']
  }
  if (finishReason === 'max-tokens' && finalResponse) return ['assistant', finalResponse + '\n\n（已达到输出上限）']
  if (finishReason === 'aborted') return ['error', '已停止']
  if (finishReason === 'blocked') return ['error', '当前操作未获许可']
  if (result.events.some(e => e.type === 'command/done')) return ['error', '命令未完成，请检查命令及参数']
  return ['error', '请求未完成，请检查模型地址、名称、密钥和网络']
}

export class Personal {
  readonly settings: Settings
  readonly history: History
  readonly usage: UsageLedger
  readonly #home: string
  readonly #notify: () => void
  #current?: { turn: Turn; done: Promise<void> }
  #owner?: { sessionId: string; runtime: Runtime }
  #closed = false

  constructor(db: DatabaseSync, home: string, env: NodeJS.ProcessEnv, notify: () => void) {
    this.settings = new Settings(db, home, env)
    this.history = new History(db)
    this.usage = new UsageLedger(db)
    this.#notify = notify
    this.#home = join(home, 'runtime')
  }

  get active() { return this.#current?.turn.progress ?? null }

  async configure(settings: unknown) {
    if (this.#current || this.#closed) throw busy()
    this.settings.save(settings)
    this.#notify()
    await this.#release()
  }

  run(input: Input) {
    if (this.#current || this.#closed) throw busy()
    const preferences = this.settings.preferences
    if (input.image && !preferences.vision) throw new TeamError(400, 'vision', '请先为支持图片的模型启用图片输入')
    const workspace = input.sessionId ? this.history.get(input.sessionId).workspace : preferences.workspace
    requireWorkspace(workspace)
    const session = this.history.begin(input, workspace)
    const turn = new Turn(session.id, this.#notify)
    const done = Promise.resolve().then(() => this.#execute(turn, session, input)).finally(() => {
      turn.abort.abort()
      this.#current = undefined
      this.#notify()
    })
    this.#current = { turn, done }
    this.#notify()
    return { sessionId: session.id }
  }

  async #release() {
    const previous = this.#owner
    this.#owner = undefined
    await previous?.runtime.close()
  }

  // Keep live session tools working across consecutive turns. Switching uses native persisted resume.
  async #session(record: SessionRecord, signal: AbortSignal) {
    if (this.#owner?.sessionId === record.id) return this.#owner.runtime.harness.session(record.id)
    await this.#release()
    signal.throwIfAborted()
    const runtime = await openRuntime({
      home: this.#home, key: this.settings.key,
      preferences: { ...this.settings.preferences, workspace: record.workspace },
      question: async (q, ctx) => this.#current?.turn.question(q, ctx.signal) ?? { cancelled: true },
      approval: async a => this.#current?.turn.approval(a) ?? { outcome: 'rejected' },
    })
    this.#owner = { runtime, sessionId: record.id }
    signal.throwIfAborted()
    if (record.initialized) return runtime.harness.resumeSession(record.id)
    const handle = runtime.harness.session(record.id)
    await handle.getWorkingDirectory()
    this.history.initialized(record.id)
    return handle
  }

  async #execute(turn: Turn, record: SessionRecord, input: Input) {
    const { signal } = turn.abort
    let result: ['assistant' | 'error', string]
    try {
      const session = await this.#session(record, signal)
      signal.throwIfAborted()
      const blocks: SdkPromptContentBlock[] = []
      if (input.text) blocks.push({ type: 'text', text: input.text })
      if (input.image) blocks.push(input.image)
      const observe = this.usage.observe(this.settings.preferences.model, 'personal')
      const response = await session.run(blocks, {
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        onNotification: event => {
          observe(event)
          turn.observe(event)
        },
      })
      result = outcome(response)
    } catch {
      result = ['error', '助手未完成本次请求，请检查模型配置和工作区']
      try { await this.#release() } catch { result = ['error', '未能正常关闭助手，请重启工作台'] }
    }
    if (signal.aborted) result = ['error', '已停止']
    this.history.finish(record.id, ...result)
  }

  interact(input: StudioApi['interact'][0]) {
    if (!this.#current) throw inactive()
    this.#current.turn.interact(input)
  }

  async stop(id: string) {
    const current = this.#current
    if (!current || current.turn.progress.sessionId !== id) throw inactive()
    current.turn.abort.abort()
    await Promise.all([this.#release(), current.done])
  }

  async close() {
    this.#closed = true
    if (this.#current) await this.stop(this.#current.turn.progress.sessionId)
    else await this.#release()
  }

  /** Fresh text-only process for one incoming request. Never forward raw SDK errors or history. */
  async respond({ from, text }: PendingMessage, signal: AbortSignal) {
    signal.throwIfAborted()
    const preferences = this.settings.preferences
    const runtime = await openRuntime({ home: this.#home, preferences, key: this.settings.key, peer: true })
    const stop = () => { void runtime.close().catch(() => { /* observed in finally */ }) }
    signal.addEventListener('abort', stop, { once: true })
    try {
      signal.throwIfAborted()
      const result = await runtime.harness.run('来自 @' + from + ' 的好友消息：\n' + text, {
        onNotification: this.usage.observe(preferences.model, 'peer'),
      })
      signal.throwIfAborted()
      if (result.finishReason !== 'completed' || !result.finalResponse.trim()) {
        throw new TeamError(502, 'no_answer', '助手未能生成完整答复，请检查模型设置')
      }
      return result.finalResponse
    } finally {
      signal.removeEventListener('abort', stop)
      await runtime.close()
    }
  }
}
