import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { serveMobile, type MobileHostOptions } from '../shared/mobile-client.ts'
import type { DesktopMobileState, StudioApi } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'
import { staleLogin, type TeamIdentity } from './team-login.ts'

type Host = {
  db: DatabaseSync
  relay: string
  developmentHandle?: string
  notify(): void
  bind(owner: string): MobileHostOptions['handle']
  unbind(): void
}

const platform = process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows 电脑' : 'Linux 电脑'

/** One outbound registration per verified login. User preference outlives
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

  online(login: TeamIdentity) {
    const { user, client } = login
    if (user.handle === this.#host.developmentHandle) return
    if (this.#login?.client !== client) {
      this.logout()
      this.#login = { client, user }
      try {
        const row = this.#host.db.prepare('SELECT name, enabled FROM local_mobile_preferences WHERE relay = ? AND owner = ?')
          .get(this.#host.relay, user.handle)
        const name = row ? String(row.name) : platform
        const enabled = !row || !!row.enabled
        this.#state = { name, enabled, revision: randomUUID(), status: enabled ? 'offline' : 'disabled', connections: 0 }
        this.#handler = this.#host.bind(user.handle)
      } catch {
        this.#state = { name: platform, revision: randomUUID(), enabled: false, status: 'storage', connections: 0 }
      }
    }
    if (this.#ready) return
    this.#ready = true
    this.#start()
  }

  pause() {
    this.#ready = false
    this.#stop()
    if (this.#state?.enabled) this.#publish('offline')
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

  configure(login: TeamIdentity, change: StudioApi['setMobile'][0]) {
    const state = this.#state
    if (!state || !this.#handler || this.#login?.client !== login.client || state.revision !== change.ifMatch) {
      throw staleLogin()
    }
    const name = 'name' in change ? change.name : state.name
    const enabled = 'enabled' in change ? change.enabled : state.enabled
    try {
      this.#host.db.prepare(`
        INSERT INTO local_mobile_preferences (relay, owner, name, enabled) VALUES (?, ?, ?, ?)
        ON CONFLICT(relay, owner) DO UPDATE SET name = excluded.name, enabled = excluded.enabled
      `).run(this.#host.relay, login.user.handle, name, Number(enabled))
    } catch {
      // A failed disable must still withdraw current access synchronously.
      if (!enabled) {
        this.#stop()
        this.#state = { name, enabled: false, status: 'storage', revision: randomUUID(), connections: 0 }
        this.#host.notify()
      }
      throw new TeamError(500, 'mobile_storage', '手机连接设置未保存，请检查本机存储。')
    }
    this.#stop()
    this.#state = { name, enabled, revision: randomUUID(), status: enabled ? 'offline' : 'disabled', connections: 0 }
    this.#host.notify()
    this.#start()
  }

  #stop() {
    this.#controller?.abort()
    this.#controller = undefined
  }

  #publish(status: DesktopMobileState['status'], connections = 0, code?: string) {
    if (!this.#state) return
    this.#state = { ...this.#state, status, connections, code }
    this.#host.notify()
  }

  #start() {
    if (!this.#login || !this.#ready || !this.#state?.enabled || !this.#handler || this.#controller) return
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
              this.#publish('online', update.connections, update.computerId.slice(0, 8))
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
