import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { serveMobile, type MobileHostOptions } from '../shared/mobile-client.ts'
import type { DesktopMobileState, StudioApi } from '../shared/studio.ts'
import { TeamError, type Friend } from '../shared/team.ts'
import { desktopPlatform, staleLogin, type TeamIdentity } from './team-login.ts'

type Host = {
  db: DatabaseSync
  relay: string
  developmentHandle?: string
  notify(): void
  friendsChanged(before: Friend[], next: Friend[]): void
  bind(owner: string): MobileHostOptions['handle']
  unbind(): void
}

const defaultName = desktopPlatform === 'Mac' ? 'Mac' : desktopPlatform === 'Desktop' ? '电脑' : desktopPlatform + ' 电脑'

/** One outbound registration per verified login. The computer name outlives
 * sign-out; the computer ID, active phones, pending work and key never do. */
export class DesktopMobile {
  readonly #host: Host
  #login?: TeamIdentity
  #state?: DesktopMobileState
  #handler?: MobileHostOptions['handle']
  #ready = false
  #controller?: AbortController
  #drained = Promise.resolve()

  constructor(host: Host) {
    this.#host = host
    host.db.exec(`
      CREATE TABLE IF NOT EXISTS local_mobile_preferences (
        relay TEXT NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL,
        PRIMARY KEY (relay, owner)
      ) STRICT;
    `)
  }

  get state() { return this.#state }

  friendsChanged(before: Friend[], next: Friend[]) {
    if (this.#state?.connections) this.#host.friendsChanged(before, next)
  }

  online(login: TeamIdentity) {
    const { user, client } = login
    if (user.handle === this.#host.developmentHandle) return
    if (this.#login?.client !== client) {
      this.logout()
      this.#login = { client, user }
      try {
        const row = this.#host.db.prepare('SELECT name FROM local_mobile_preferences WHERE relay = ? AND owner = ?')
          .get(this.#host.relay, user.handle)
        const name = row ? String(row.name) : defaultName
        this.#state = { name, revision: randomUUID(), status: 'offline', connections: 0 }
        this.#handler = this.#host.bind(user.handle)
      } catch {
        this.#state = { name: defaultName, revision: randomUUID(), status: 'storage', connections: 0 }
      }
    }
    if (this.#ready) return
    this.#ready = true
    this.#start()
  }

  pause() {
    this.#ready = false
    this.#stop()
    if (this.#handler) this.#publish('offline')
  }

  logout() {
    this.#ready = false
    this.#stop()
    this.#state = undefined
    this.#handler = undefined
    this.#login = undefined
    this.#host.unbind()
  }

  closed() { return this.#drained }

  configure(login: TeamIdentity, { name, ifMatch }: StudioApi['setMobile'][0]) {
    const state = this.#state
    if (!state || !this.#handler || this.#login?.client !== login.client || state.revision !== ifMatch) {
      throw staleLogin()
    }
    try {
      // Older databases require enabled on insert. Never read or overwrite a saved flag.
      this.#host.db.prepare(`
        INSERT INTO local_mobile_preferences (relay, owner, name, enabled) VALUES (?, ?, ?, 1)
        ON CONFLICT(relay, owner) DO UPDATE SET name = excluded.name
      `).run(this.#host.relay, login.user.handle, name)
    } catch {
      throw new TeamError(500, 'mobile_storage', '电脑名称未保存，请检查本机存储。')
    }
    this.#stop()
    this.#state = { name, revision: randomUUID(), status: 'offline', connections: 0 }
    this.#host.notify()
    this.#start()
  }

  #stop() {
    this.#controller?.abort()
    this.#controller = undefined
  }

  #publish(status: DesktopMobileState['status'], connections = 0) {
    if (!this.#state) return
    this.#state = { ...this.#state, status, connections }
    this.#host.notify()
  }

  #start() {
    if (!this.#login || !this.#ready || !this.#state || !this.#handler || this.#controller) return
    const { client } = this.#login
    const { name } = this.#state
    const handle = this.#handler
    const { signal } = this.#controller = new AbortController()
    this.#publish('connecting')
    this.#drained = this.#drained.then(async () => {
      let backoff = 1000
      while (!signal.aborted) {
        try {
          await serveMobile(client, {
            name, signal, handle,
            onState: update => {
              if (signal.aborted) return
              if (!update) return this.#publish('retrying')
              this.#publish('online', update.connections)
              backoff = 1000
            },
          })
        } catch (error) {
          if (signal.aborted) return
          if (error instanceof TeamError) {
            if (error.status === 401 || error.status === 403) return this.#publish('blocked')
            if (error.status === 404 || error.code === 'protocol') return this.#publish('unsupported')
          }
        }
        if (signal.aborted) return
        this.#publish('retrying')
        await delay(backoff, undefined, { signal, ref: false }).catch(() => {})
        backoff = Math.min(backoff * 2, 30_000)
      }
    })
  }
}
