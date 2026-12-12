import { randomUUID } from 'node:crypto'
import { validatedSessionEvent, type HarnessNotification, type SdkUserQuestionRequest, type SdkUserQuestionResult } from '../sdk/index.ts'
import type { ApprovalRequestParams, ApprovalRequestResult } from '../sdk/protocol.ts'
import type { Interaction, Progress, StudioApi } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'

type Answer = StudioApi['interact'][0]['answer']
type Prompt = Omit<Extract<Interaction, {kind: 'question'}>, 'id'> | Omit<Extract<Interaction, {kind: 'approval'}>, 'id'>

function matches(item: Prompt, answer: Answer) {
  if (item.kind === 'approval') return 'outcome' in answer
  if ('cancelled' in answer) return true
  if (!('answers' in answer) || answer.answers.length !== item.request.questions.length) return false
  return item.request.questions.every(q => {
    const row = answer.answers.find(a => a.id === q.id)
    return row && (row.selected.length || row.custom?.trim()) &&
      (q.multiSelect || row.selected.length <= 1) && new Set(row.selected).size === row.selected.length &&
      row.selected.every(label => q.options?.some(option => option.label === label))
  })
}

/** Per-turn one-shot callbacks. A stale tab can neither approve a later request nor retarget it. */
export class Turn {
  readonly progress: Progress
  readonly abort = new AbortController()
  readonly #notify: () => void
  readonly #pending = new Map<string, (answer: Answer) => void>()

  constructor(sessionId: string, notify: () => void) {
    this.#notify = notify
    this.progress = { sessionId, status: '正在启动助手', events: [], partial: '', interactions: [] }
  }

  observe({ method, params }: HarnessNotification) {
    if (this.abort.signal.aborted) return
    if (method === 'subagent.started') return this.#status('子助手已启动')
    if (method === 'subagent.finished') return this.#status('子助手已结束')
    if (method !== 'session.event' || params.sessionId !== this.progress.sessionId) return
    const event = validatedSessionEvent(params.event)
    switch (event.type) {
      case 'command/run': return this.#status('正在处理命令')
      case 'step/start': return this.#status('正在思考')
      case 'tool/call': return this.#status('正在使用 ' + event.data.name)
      case 'tool/result': return this.#status(event.data.error ? '工具执行失败' : '工具已返回')
      case 'assistant/message': {
        const text = event.data.message.content.filter(b => b.type === 'text').map(b => b.text).join('')
        if (text) {
          this.progress.partial = text
          this.#notify()
        }
        break
      }
    }
  }

  #status(status: string) {
    const { events, interactions } = this.progress
    this.progress.status = interactions.length ? '等待你的确认' : status
    if (events.at(-1) !== status) events.push(status)
    if (events.length > 30) events.shift()
    this.#notify()
  }

  async question(request: SdkUserQuestionRequest, signal: AbortSignal): Promise<SdkUserQuestionResult> {
    const answer = await this.#wait({ kind: 'question', request }, AbortSignal.any([signal, this.abort.signal]))
    return 'outcome' in answer ? { cancelled: true } : answer
  }

  async approval(request: ApprovalRequestParams): Promise<ApprovalRequestResult> {
    const answer = await this.#wait({ kind: 'approval', request }, this.abort.signal)
    return 'outcome' in answer ? answer : { outcome: 'rejected' }
  }

  #wait(prompt: Prompt, signal: AbortSignal) {
    const id = randomUUID()
    const cancelled: Answer = prompt.kind === 'approval' ? { outcome: 'rejected' } : { cancelled: true }
    return new Promise<Answer>(resolve => {
      if (signal.aborted) return resolve(cancelled)
      const finish = (answer: Answer) => {
        if (!matches(prompt, answer)) throw new TeamError(400, 'bad_answer', '回答与当前请求不匹配')
        this.#pending.delete(id)
        signal.removeEventListener('abort', cancel)
        this.progress.interactions = this.progress.interactions.filter(i => i.id !== id)
        this.#status(this.abort.signal.aborted ? '正在停止' : '正在继续')
        resolve(answer)
      }
      const cancel = () => finish(cancelled)
      this.#pending.set(id, finish)
      signal.addEventListener('abort', cancel, { once: true })
      this.progress.interactions.push({ ...prompt, id })
      this.#status('等待你的确认')
    })
  }

  interact({ id, answer }: StudioApi['interact'][0]) {
    const submit = this.#pending.get(id)
    if (!submit) throw new TeamError(409, 'expired', '该请求已失效')
    submit(answer)
  }
}
