/** A counter for one SSE response, never a message ID or a global activity count. */
export class NotificationFrames {
  #revision = 0

  refresh() {
    return `id: ${++this.#revision}\ndata: refresh\n\n`
  }

  checkpoint() {
    return `event: checkpoint\ndata: ${this.#revision}\n\n`
  }
}

/** Track invalidations on one connection. A newer heartbeat covers a missed refresh. */
export function notificationCursor() {
  let seen = 0
  return (event: string, data: string | undefined, id?: string) => {
    const refresh = (!event || event === 'message') && data === 'refresh'
    const value = event === 'checkpoint' ? data : refresh ? id : undefined
    // Legacy refreshes have no sequence; comments and unknown events never invalidate.
    if (!value || !/^[1-9]\d*$/.test(value)) return refresh
    const revision = Number(value)
    if (!Number.isSafeInteger(revision)) return refresh
    if (revision <= seen) return false
    seen = revision
    return true
  }
}
