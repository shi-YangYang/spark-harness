// Built against the pinned bridge sources. No Bridge, server, local config,
// account runtime, background scheduler, or third-party agent is started.
import { AdapterRegistry } from 'wx-bridge/adapters/registry.ts'
import { openDatabase } from 'wx-bridge/db/index.ts'
import { systemClock } from 'wx-bridge/domain/clock.ts'
import { silentLogger } from 'wx-bridge/domain/logger.ts'
import { AdapterSendError } from 'wx-bridge/domain/types.ts'
import { SendScheduler } from 'wx-bridge/governor/scheduler.ts'
import { AccountService } from 'wx-bridge/services/accounts.ts'
import { EventBus } from 'wx-bridge/services/events.ts'
import { MessageService } from 'wx-bridge/services/messages.ts'
import { OutboxService } from 'wx-bridge/services/outbox.ts'

// One queue per authenticated session. Respect quiet hours and run a single
// tick per authorized request; never load wx-bridge's environment or credentials.
export function createOutbox(directory) {
  const config = { mediaDir: directory, agentWorkspace: directory, mediaMaxBytes: 25 * 1024 * 1024, timezone: 'Asia/Shanghai' }
  const db = openDatabase(':memory:')
  const events = new EventBus()
  const accounts = new AccountService(db, systemClock, config, events)
  const messages = new MessageService(db, systemClock, events)
  const outbox = new OutboxService(db, systemClock, events, accounts, config, Math.random)
  const account = accounts.create({ name: 'spark', adapter: 'native-api', adapterConfig: {}, profile: 'cautious', limits: null })
  accounts.applyAdapterStatus(account.id, true)

  let closed = false
  let active
  const adapters = new AdapterRegistry()
  adapters.register({
    type: account.adapter,
    async send(sender, conversationId, content, { requestId, kind, mediaPath, meta }) {
      if (closed || !active?.send || requestId !== active.id || sender.id !== account.id) {
        throw new AdapterSendError('invalid', '微信发送授权已失效')
      }
      const send = active.send
      active.send = undefined
      try {
        await send({
          requestId, conversationId, kind, content,
          ...(mediaPath && { mediaPath, fileName: meta.media.displayName ?? meta.media.name }),
          ...(meta.sendOptions?.quoteMessageId && { quoteMessageId: meta.sendOptions.quoteMessageId }),
        })
      } catch (error) {
        throw new AdapterSendError(error?.code === 'risk' ? 'risk' : 'transient', '微信投递结果未确认')
      }
    },
  })
  const scheduler = new SendScheduler(outbox, accounts, messages, adapters, events, systemClock, config, Math.random, silentLogger)

  function close() {
    if (closed) return
    closed = true
    scheduler.stop()
    if (!active) db.close()
  }

  async function deliver(item, send) {
    if (closed || active) return 'blocked'
    const { idempotencyKey, conversationId, kind, content, mediaPath, fileName, quoteMessageId } = item
    // A caption would enqueue a second, independently deliverable message.
    if (!idempotencyKey?.trim() || !['text', 'file', 'image', 'voice', 'video'].includes(kind) ||
        (kind !== 'text' && (content || quoteMessageId)) ||
        outbox.findByIdempotencyKey(account.id, idempotencyKey.trim())) return 'blocked'

    let job
    try {
      job = outbox.enqueue({
        accountId: account.id, source: 'api', idempotencyKey, conversationId, content, kind, mediaPath, fileName,
        meta: { sendOptions: { quoteMessageId } },
      })
    } catch { return 'blocked' }

    active = { id: job.id, send }
    try {
      // Classify group conversations without retaining a contact directory.
      messages.syncDirectoryContacts(account.id, [{ id: job.conversationId }])
      await scheduler.tick()
      const result = outbox.get(job.id)
      // A deferral or transport error must not survive to the next approved tick.
      if (result.status === 'pending') outbox.cancel(job.id)
      if (!closed && result.status === 'sent') return 'sent'
      if (result.attempts) return 'unknown'
      return result.decision === 'defer' ? 'deferred' : 'blocked'
    } catch {
      close()
      return active.send ? 'blocked' : 'unknown'
    } finally {
      active = undefined
      if (closed) db.close()
    }
  }

  return { deliver, close }
}
