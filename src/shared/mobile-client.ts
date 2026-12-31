import { randomUUID, type ECDH } from 'node:crypto'
import { computerCipher, correlation, mobileKey, mobilePublic, phoneCipher } from './mobile-crypto.ts'
import { mobileOutput, type MobileAction, type MobileResult } from './mobile.ts'
import type { MobileDelivery, MobileEnvelope, MobileHeader } from './mobile-wire.ts'
import { TeamError, type TeamClient } from './team.ts'

export type MobileHostState = { computerId: string; connections: number }
export type MobileHostOptions = {
  name: string
  signal: AbortSignal
  onState?: (state: MobileHostState | null) => void
  handle: (input: MobileAction, signal: AbortSignal, channelId: string) => Promise<MobileResult>
}

// A phone blocks further writes while a send is unresolved. Keep only the last
// validated acceptance, scoped to this registration, never a replayable action.
function withSendReceipt(handle: MobileHostOptions['handle']) {
  let last: { requestId: string; workspaceId: string; sessionId: string } | undefined
  return async (input: MobileAction, signal: AbortSignal, header: MobileHeader): Promise<MobileResult> => {
    const result = await handle(input, signal, header.channelId)
    if (input.action === 'send' && mobileOutput(input, result).action === 'send') {
      last = { requestId: header.requestId, workspaceId: input.workspaceId, sessionId: input.sessionId }
    }
    if (input.action === 'history' && result.action === 'history') {
      // Never trust an echoed query. Only this transport sees the original envelope.
      if (result.sendReceipt !== undefined) return { action: 'error', code: 'failed' }
      if (last && last.requestId === input.sendReceipt &&
          last.workspaceId === input.workspaceId && last.sessionId === input.sessionId) {
        return { ...result, sendReceipt: last.requestId }
      }
    }
    return result
  }
}

async function respond(client: TeamClient, key: ECDH, delivery: MobileDelivery, signal: AbortSignal, handle: ReturnType<typeof withSendReceipt>) {
  const { envelope, publicKey } = delivery
  const box = computerCipher(key, publicKey)
  const header = correlation(envelope)
  const start = performance.now()
  // The caller may have disconnected while a poll was in transit. This also
  // prevents a duplicated poll response from running the same mutation twice.
  const { serverTime } = await client.mobile.claim(header, signal)
  const remaining = Math.floor(header.expiresAt - serverTime - (performance.now() - start))
  if (remaining <= 0 || signal.aborted) return
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(remaining)])
  const deliver = async (reply: MobileEnvelope) => {
    try { await client.mobile.reply(reply, deadline) }
    catch (error) { if (!deadline.aborted) throw error }
  }
  let input: MobileAction
  try { input = box.read(envelope) }
  catch { return deliver(box.reject(header)) }
  let result: MobileResult
  try { result = await handle(input, deadline, header) }
  catch { result = { action: 'error', code: 'failed' } }
  if (!deadline.aborted) await deliver(box.reply(header, input, result))
}

/** One desktop login, one ephemeral key. Reconnect with a fresh invocation;
 * never reissue an action when transport outcome is uncertain. */
export async function serveMobile(client: TeamClient, options: MobileHostOptions) {
  const key = mobileKey()
  const { computerId } = await client.mobile.open({ name: options.name, publicKey: mobilePublic(key) }, options.signal)
  const handle = withSendReceipt(options.handle)
  const stop = new AbortController()
  const running = AbortSignal.any([options.signal, stop.signal])
  const jobs = new Map<string, AbortController>()
  let connections = -1
  try {
    while (!running.aborted) {
      const update = await client.mobile.poll(computerId, running)
      for (const [id, job] of jobs) {
        if (!update.active.includes(id)) {
          job.abort()
          jobs.delete(id)
        }
      }
      if (update.connections !== connections) {
        connections = update.connections
        options.onState?.({ computerId, connections })
      }
      const { request } = update
      if (!request || running.aborted) continue
      const { requestId, computerId: target } = request.envelope
      if (target !== computerId || !update.active.includes(requestId) || jobs.has(requestId)) {
        throw new TeamError(502, 'protocol', '手机连接数据无效')
      }
      // Keep polling so disconnects and cancellation can interrupt pending jobs.
      const job = new AbortController()
      jobs.set(requestId, job)
      const signal = AbortSignal.any([running, job.signal])
      void respond(client, key, request, signal, handle).catch(error => {
        if (signal.aborted || (error instanceof TeamError && error.code === 'mobile_stale')) return
        stop.abort(error)
      }).finally(() => {
        if (jobs.get(requestId) === job) jobs.delete(requestId)
      })
    }
    if (stop.signal.aborted) throw stop.signal.reason
  } catch (error) {
    if (!options.signal.aborted) throw error
  } finally {
    stop.abort()
    options.onState?.(null)
    await client.mobile.close(computerId, AbortSignal.timeout(2000)).catch(() => {})
  }
}

/** A phone channel is pinned to the selected registration. Keep it alive
 * with pulse while visible; switching targets requires a new connection. */
export async function connectMobile(client: TeamClient, computerId: string, signal?: AbortSignal) {
  const key = mobileKey()
  const connection = await client.mobile.connect({ computerId, publicKey: mobilePublic(key) }, signal)
  const channel = { computerId, channelId: connection.channelId }
  const box = phoneCipher(key, connection.publicKey)
  const stop = new AbortController()
  const active = (signal?: AbortSignal) => signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
  let clock = connection.serverTime - performance.now()
  return {
    computerId,
    async pulse(signal?: AbortSignal) {
      const { serverTime } = await client.mobile.pulse(channel, active(signal))
      clock = serverTime - performance.now()
    },
    async call(input: MobileAction, signal?: AbortSignal) {
      const current = active(signal)
      current.throwIfAborted()
      const header = { ...channel, requestId: randomUUID(), expiresAt: Math.floor(clock + performance.now()) + 12_000 }
      const envelope = box.request(header, input)
      try {
        const reply = await client.mobile.call(envelope, current)
        current.throwIfAborted()
        return box.read(header, input, reply)
      } catch (error) {
        if (!stop.signal.aborted && (current.aborted || (error instanceof TeamError && error.code === 'unreachable'))) {
          await client.mobile.cancel(header, AbortSignal.timeout(2000)).catch(() => {})
        }
        throw error
      }
    },
    async disconnect() {
      stop.abort()
      await client.mobile.disconnect(channel, AbortSignal.timeout(2000))
    },
  }
}
