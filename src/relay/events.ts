import { Server, type ServerResponse } from 'node:http'
import { TeamError } from '../shared/team.ts'
import type { Principal } from './accounts.ts'

type Stream = { session: Principal; response: ServerResponse }

/** A stream carries invalidations only, never account data, text or authentication tokens. */
export class RelayServer extends Server {
  readonly #streams = new Map<string, Set<Stream>>()

  subscribe(session: Principal, response: ServerResponse) {
    const streams = this.#streams.get(session.handle) ?? new Set<Stream>()
    if (streams.size >= 12) throw new TeamError(429, 'streams', '同时连接的设备过多')
    const stream = { session, response }
    this.#streams.set(session.handle, streams)
    streams.add(stream)
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no'
    })
    const heartbeat = setInterval(() => this.#write(stream, ': keepalive'), 15000)
    response.once('close', () => {
      clearInterval(heartbeat)
      streams.delete(stream)
      if (!streams.size) this.#streams.delete(session.handle)
    })
    this.#write(stream, 'data: refresh')
  }

  #write({ response, session }: Stream, data: string) {
    if (response.writableEnded) return
    if (Date.now() >= session.expires) response.end()
    else if (!response.write(data + '\n\n')) response.destroy()
  }

  refresh(...handles: string[]) {
    for (const handle of handles) {
      for (const stream of this.#streams.get(handle) ?? []) this.#write(stream, 'data: refresh')
    }
  }

  revoke(session: Principal) {
    for (const stream of this.#streams.get(session.handle) ?? []) {
      if (Buffer.from(stream.session.hash).equals(session.hash)) stream.response.end()
    }
  }

  override close(callback?: (error?: Error) => void) {
    for (const streams of this.#streams.values()) {
      for (const stream of streams) stream.response.end()
    }
    return super.close(callback)
  }
}
