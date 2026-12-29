import { once } from 'node:events'
import type { ServerResponse } from 'node:http'
import { TeamError } from '../shared/team.ts'
import { OFFICIAL_KEY_CHAR, OFFICIAL_KEY_MAX } from './official-settings.ts'

export function upstreamFailure(status?: number) {
  if (status === 402) return new TeamError(402, 'official_balance', 'spark订阅额度不足，请联系管理员')
  if (status === 429) return new TeamError(429, 'official_limited', 'spark订阅请求较多，请稍后重试')
  return new TeamError(502, 'official_unavailable', 'spark订阅暂时不可用，请稍后重试或联系管理员')
}

// Parse complete OpenAI packets, not network chunks. A provider can report an
// error after HTTP 200, including halfway through a streamed tool response.
function packet(raw: string) {
  const value = JSON.parse(raw)
  if (value?.error != null || !Array.isArray(value?.choices) ||
    value.choices.some((choice: { error?: unknown; finish_reason?: string }) =>
      !choice || choice.error != null || choice.finish_reason === 'error')) throw upstreamFailure()
  const { id, object, created, model, choices, usage } = value
  return { id, object, created, model, choices, usage }
}

function checked(value: unknown, key: string) {
  const result = JSON.stringify(value)
  if (result.includes(key)) throw upstreamFailure()
  return result
}

// Clients concatenate deltas by choice, field and tool index, not by SSE event.
// Buffer only a bounded token suffix. The active key must never determine
// where ordinary deltas are split or supply any of their output text.
function streamPackets(key: string) {
  const pending = new Map<string, { index: number; field: string | number; text: string }>()
  let header = {}

  function filter(index: number, field: string | number, chunk: string, finished: boolean) {
    const id = index + ':' + field
    const text = (pending.get(id)?.text ?? '') + chunk
    if (text.includes(key)) throw upstreamFailure()
    pending.delete(id)
    if (finished) return text
    const start = Math.max(0, text.length - OFFICIAL_KEY_MAX + 1)
    let end = text.length
    while (end > start && (text[end - 1] === '=' || OFFICIAL_KEY_CHAR.test(text[end - 1]))) end--
    if (end === text.length) return text
    if (pending.size >= 128) throw upstreamFailure()
    // Copy the small suffix rather than pinning a potentially large SSE string.
    pending.set(id, { index, field, text: Buffer.from(text.slice(end)).toString() })
    return text.slice(0, end)
  }

  // Release unmatched suffixes before the corresponding finish marker. Errors,
  // cancellation and premature EOF never flush potentially sensitive fragments.
  function flush(choice?: number) {
    if (!pending.size) return ''
    type Delta = { tool_calls?: unknown[]; [field: string]: unknown }
    const deltas = new Map<number, Delta>()
    for (const [id, { index, field, text }] of pending) {
      if (choice !== undefined && choice !== index) continue
      const delta: Delta = deltas.get(index) ?? {}
      if (typeof field === 'number') {
        (delta.tool_calls ??= []).push({ index: field, function: { arguments: text } })
      } else delta[field] = field === 'function_call' ? { arguments: text } : text
      deltas.set(index, delta)
      pending.delete(id)
    }
    if (!deltas.size) return ''
    const choices = Array.from(deltas, ([index, delta]) => ({ index, delta, finish_reason: null }))
    return 'data: ' + checked({ ...header, choices }, key) + '\n\n'
  }

  function event(raw: string) {
    const value = packet(raw)
    const { id, object, created, model, choices } = value
    header = { id, object, created, model }
    let before = ''
    for (const [position, choice] of choices.entries()) {
      const index = choice.index ?? position
      if (!Number.isSafeInteger(index)) throw upstreamFailure()
      const finished = choice.finish_reason != null
      const part = (field: string | number, chunk: string) => filter(index, field, chunk, finished)
      const delta = choice.delta
      for (const field of ['content', 'reasoning_content', 'reasoning', 'reasoning_text', 'thinking', 'refusal']) {
        if (typeof delta?.[field] === 'string') delta[field] = part(field, delta[field])
      }
      if (typeof delta?.function_call?.arguments === 'string') {
        delta.function_call.arguments = part('function_call', delta.function_call.arguments)
      }
      if (Array.isArray(delta?.tool_calls)) {
        for (const [slot, tool] of delta.tool_calls.entries()) {
          if (typeof tool?.function?.arguments !== 'string') continue
          const call = tool.index ?? slot
          if (!Number.isSafeInteger(call)) throw upstreamFailure()
          tool.function.arguments = part(call, tool.function.arguments)
        }
      }
      if (finished) before += flush(index)
    }
    return before + 'data: ' + checked(value, key) + '\n\n'
  }
  return { event, flush }
}

async function* lines(source: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let partial = ''
  for (;;) {
    const { done, value } = await source.read()
    const parts = (partial + decoder.decode(value, { stream: !done })).split('\n')
    partial = parts.pop()!
    if (partial.length > 4 * 1024 * 1024) throw upstreamFailure()
    yield* parts
    if (done) {
      if (partial) yield partial
      return
    }
  }
}

export async function officialResponse(response: Response, res: ServerResponse, key: string, signal: AbortSignal) {
  if (!response.ok || !response.body || signal.aborted) {
    void response.body?.cancel().catch(() => {})
    throw upstreamFailure(response.status)
  }
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    res.setHeader('Cache-Control', 'no-store, no-transform')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'text/event-stream') {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
      res.setHeader('X-Accel-Buffering', 'no')
      const packets = streamPackets(key)
      for await (const line of lines(reader)) {
        signal.throwIfAborted()
        if (/^event:\s*error\s*$/.test(line)) throw upstreamFailure()
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') {
          res.end(packets.flush() + 'data: [DONE]\n\n')
          return
        }
        if (!res.write(packets.event(data))) await once(res, 'drain', { signal })
      }
      throw upstreamFailure() // EOF without [DONE] is not a successful completion.
    }

    let size = 0
    const chunks: Uint8Array[] = []
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > 16 * 1024 * 1024) throw upstreamFailure()
      chunks.push(value)
    }
    const data = checked(packet(Buffer.concat(chunks).toString('utf8')), key)
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(data)
  } catch {
    throw upstreamFailure()
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}
