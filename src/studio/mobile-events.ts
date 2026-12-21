import { randomUUID } from 'node:crypto'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { MobileAction, MobileEvent, MobileResult } from '../shared/mobile.ts'
import { MOBILE_DEVICES } from '../shared/mobile-wire.ts'
import { MobileFailure, reference, type MobileScope } from './mobile-access.ts'

type Reader = Pick<MobileScope, 'check' | 'target'>
type Watch = Extract<MobileAction, { action: 'watch' }>
type Batch = Extract<MobileResult, { action: 'watch' }>
type Kind = MobileEvent['kind']
type Lease = {
  prefix: string
  acknowledged: number
  focus?: string
  expiry?: NodeJS.Timeout
  wake?: () => void
}
const capacity = 48
const waitMs = 7_000

/** Only session references and invalidation kinds. No durable queue, titles,
 * prompt objects or output payloads. Each encrypted phone channel has its own
 * waterline. A cancelled read can resume from its last acknowledged cursor. */
export function mobileEvents() {
  const leases = new Map<string, Lease>()
  const ring: { id: SessionId; kind: Kind }[] = []
  let head = 0

  function remove(channel: string) {
    const lease = leases.get(channel)
    if (!lease) return
    leases.delete(channel)
    clearTimeout(lease.expiry)
    lease.wake?.()
    if (!leases.size) ring.length = 0
  }

  function clear() {
    for (const channel of leases.keys()) remove(channel)
  }

  function emit(id: SessionId, kind: Kind) {
    if (!leases.size) return
    if (kind === 'output' && !focused(id)) return
    if (ring.length === capacity) ring.shift()
    ring.push({ id, kind })
    head++
    for (const lease of leases.values()) lease.wake?.()
  }

  function focused(id: SessionId) {
    if (!leases.size) return false
    const sessionId = reference('session', id)
    return Array.from(leases.values()).some(lease => lease.focus === sessionId)
  }

  function read(scope: Reader, input: Watch, after: number) {
    const latest = new Map<string, MobileEvent>()
    for (const { id, kind } of ring.slice(ring.length - (head - after))) {
      if (kind === 'output' && !input.focus || kind === 'changed' && input.background) continue
      const target = scope.target(id)
      if (!target) continue
      if (kind === 'output' &&
          (target.sessionId !== input.focus?.sessionId || target.workspaceId !== input.focus.workspaceId)) continue
      // A title change, idle transition or last stream delta must not obscure
      // a terminal state. A later real transition supersedes a stale prompt.
      if (latest.has(id) && (kind === 'changed' || kind === 'output')) continue
      latest.set(id, { ...target, kind })
    }
    return [...latest.values()]
  }

  function open(channel: string) {
    if (leases.size >= MOBILE_DEVICES) {
      const idle = Array.from(leases).find(([, value]) => !value.wake)
      if (!idle) throw new MobileFailure('busy')
      remove(idle[0])
    }
    const lease: Lease = { prefix: randomUUID() + '_', acknowledged: head }
    leases.set(channel, lease)
    return lease
  }

  async function watch(scope: Reader, input: Watch, signal: AbortSignal, channel: string): Promise<Batch> {
    scope.check()
    if (leases.get(channel)?.wake) throw new MobileFailure('busy')
    if (!input.cursor) remove(channel)
    const lease = leases.get(channel) ?? open(channel)
    clearTimeout(lease.expiry)
    lease.expiry = setTimeout(() => remove(channel), 25_000).unref()
    lease.focus = input.focus?.sessionId
    const reply = (events: MobileEvent[], reset = false): Batch =>
      ({ action: 'watch', cursor: lease.prefix + head, events, reset })
    if (!input.cursor) return reply([])
    let after = input.cursor.startsWith(lease.prefix) ? Number(input.cursor.slice(lease.prefix.length)) : -1
    if (!Number.isSafeInteger(after) || after < lease.acknowledged || after > head) {
      lease.acknowledged = head
      return reply([], true)
    }
    lease.acknowledged = after
    const end = performance.now() + waitMs
    while (true) {
      scope.check()
      if (leases.get(channel) !== lease) throw new MobileFailure('unavailable')
      if (after < head - ring.length) return reply([], true)
      const events = read(scope, input, after)
      after = head
      const remaining = end - performance.now()
      if (events.length || remaining <= 0) return reply(events)
      // The relay cannot classify ciphertext. Keep at least half of this
      // computer's slots free for foreground operations even with eight phones.
      if (Array.from(leases.values()).filter(entry => entry.wake).length >= MOBILE_DEVICES / 2) {
        return { ...reply([]), deferred: true }
      }
      await new Promise<void>(resolve => {
        const wake = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', wake)
          lease.wake = undefined
          resolve()
        }
        const timer = setTimeout(wake, Math.ceil(remaining))
        signal.addEventListener('abort', wake, { once: true })
        lease.wake = wake
      })
    }
  }

  return {
    watch, emit, clear, get active() { return !!leases.size },
    // A legacy phone does not send watch; retain its bounded live projection.
    needsText: (id: SessionId, connections: number) => connections > 0 && (connections > leases.size || focused(id)),
  }
}
