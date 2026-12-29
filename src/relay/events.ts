import { Server, type ServerResponse } from 'node:http'
import { NotificationFrames } from '../shared/notifications.ts'
import { TeamError } from '../shared/team.ts'
import { loginKey, type Principal } from './accounts.ts'
import type { MobileRelay } from './mobile.ts'
import type { OfficialRelay } from './official.ts'

type Stream = { session: Principal; response: ServerResponse; frames: NotificationFrames }

/** A stream carries invalidations only, never account data, text or authentication tokens. */
export class RelayServer extends Server {
  readonly #streams = new Map<string, Set<Stream>>()
  #drain?: NodeJS.Timeout
  mobile?: MobileRelay
  official?: OfficialRelay

  subscribe(session: Principal, response: ServerResponse, renew: () => void) {
    const streams = this.#streams.get(session.handle) ?? new Set<Stream>()
    if (streams.size >= 12) throw new TeamError(429, 'streams', '同时连接的设备过多')
    const stream = { session, response, frames: new NotificationFrames() }
    this.#streams.set(session.handle, streams)
    streams.add(stream)
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no'
    })
    const heartbeat = setInterval(() => {
      if (response.destroyed || response.writableEnded) return
      try { renew() }
      catch { return response.end() }
      this.#write(stream, 'checkpoint')
    }, 15000)
    response.once('close', () => {
      clearInterval(heartbeat)
      streams.delete(stream)
      if (!streams.size) this.#streams.delete(session.handle)
    })
    this.#write(stream, 'refresh')
  }

  #write({ response, session, frames }: Stream, kind: 'refresh' | 'checkpoint' | 'official') {
    if (response.writableEnded) return
    if (Date.now() >= session.expires) response.end()
    else if (!response.write(kind === 'official' ? 'event: official\ndata: refresh\n\n' : frames[kind]())) response.destroy()
  }

  // Separate from the directory cursor: old clients ignore this event, including at the next checkpoint.
  refreshOfficial() {
    for (const streams of this.#streams.values()) {
      for (const stream of streams) this.#write(stream, 'official')
    }
  }

  refresh(...handles: string[]) {
    for (const handle of handles) {
      for (const stream of this.#streams.get(handle) ?? []) this.#write(stream, 'refresh')
    }
  }

  onlineLogins(handle: string, valid: ReadonlySet<string>, now: number) {
    const online = this.mobile?.onlineLogins(handle, valid, now) ?? new Set<string>()
    for (const { session, response } of this.#streams.get(handle) ?? []) {
      if (!response.destroyed && !response.writableEnded) online.add(loginKey(session))
    }
    return online
  }

  revoke(session: Principal) {
    this.official?.revoke(session)
    this.mobile?.revoke(session)
    for (const stream of this.#streams.get(session.handle) ?? []) {
      if (Buffer.from(stream.session.hash).equals(session.hash)) stream.response.end()
    }
  }

  revokeAccount(handle: string) {
    this.official?.revokeAccount(handle)
    this.mobile?.revokeAccount(handle)
    for (const stream of this.#streams.get(handle) ?? []) stream.response.end()
  }

  override close(callback?: (error?: Error) => void) {
    // Join a shutdown already in progress without extending its deadline.
    if (this.#drain) {
      if (callback) this.once('close', callback)
      return this
    }
    if (!this.listening) return super.close(callback)
    // Server.close() ends idle sockets, but not an incomplete upload or a stalled response.
    this.#drain = setTimeout(() => this.closeAllConnections(), 3000).unref()
    this.once('close', () => {
      clearTimeout(this.#drain)
      this.#drain = undefined
    })
    this.official?.close()
    this.mobile?.close()
    for (const streams of this.#streams.values()) {
      for (const stream of streams) stream.response.end()
    }
    return super.close(callback)
  }
}
