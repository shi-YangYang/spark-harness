import { openRuntime } from '../sdk/runtime.ts'
import type { UsageLedger } from '../plugins/usage.ts'
import type { Preferences } from '../shared/studio.ts'
import { TeamError, type PendingMessage } from '../shared/team.ts'

/** A one-turn, tool-free SDK process per request. Never forward raw SDK errors or private context. */
export function peerResponder(home: string, preferences: Preferences, key: string, usage: UsageLedger) {
  return async ({ from, text }: PendingMessage, signal: AbortSignal) => {
    signal.throwIfAborted()
    const runtime = await openRuntime({ home, preferences, key, peer: true })
    const stop = () => { void runtime.close().catch(() => { /* observed in finally */ }) }
    signal.addEventListener('abort', stop, { once: true })
    try {
      signal.throwIfAborted()
      const result = await runtime.harness.run('来自 @' + from + ' 的好友消息：\n' + text, {
        onNotification: usage.observe(preferences.model, 'peer'),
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
