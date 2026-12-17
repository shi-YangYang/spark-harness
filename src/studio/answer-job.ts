import { randomUUID } from 'node:crypto'
import type { AnswerStage } from '../shared/studio.ts'
import { messageText, TeamError, type PendingMessage } from '../shared/team.ts'

type Delivery = { resendId: string; text: string }
type Failure = { message: string; delivery?: Delivery }
export type UnfinishedAnswer = Failure | { stopped: true; delivery?: never }

type Options = {
  previous?: Delivery
  respond: (signal: AbortSignal) => Promise<string>
  send: (text: string, signal: AbortSignal) => Promise<void>
  finish: (failure?: Failure) => void
}

/** A run ID applies only until delivery starts. Resends never enter generation. */
export function startAnswer(request: PendingMessage, options: Options) {
  const controller = new AbortController()
  const { signal } = controller
  let delivery = options.previous
  let stage: AnswerStage = delivery ? { phase: 'sending' } : { phase: 'generating', runId: randomUUID() }

  async function run(): Promise<Failure | undefined> {
    if (signal.aborted) return
    try {
      if (!delivery) {
        const text = await options.respond(signal)
        // A provider may finish after cancellation. Never hand a late answer to the relay.
        if (signal.aborted) return
        if (!messageText.safeParse(text).success || !text.isWellFormed()) {
          throw new TeamError(422, 'invalid_answer', '任务结果无效或超过 16,384 个字符，未发送。')
        }
        delivery = { resendId: randomUUID(), text }
        stage = { phase: 'sending' }
      }
      await options.send(delivery.text, signal)
    } catch (error) {
      // A relay error might echo the submitted text. Do not expose it in team state.
      if (delivery) return { message: '任务结果发送未确认。重新发送不会再次执行任务。', delivery }
      return { message: error instanceof TeamError ? error.message : '任务执行失败，不会自动重试。' }
    }
  }

  function stopGeneration() {
    if (stage.phase !== 'generating') return
    stage = { phase: 'stopping' }
    controller.abort()
  }

  return {
    request,
    get stage() { return stage },
    stopGeneration,
    // Loss of consent invalidates even an in-flight delivery.
    invalidate() {
      if (stage.phase === 'sending') controller.abort()
      else stopGeneration()
    },
    // Install the job before the responder starts and keep its slot until it settles.
    done: Promise.resolve().then(run).then(failure => options.finish(signal.aborted ? undefined : failure)),
  }
}
