import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../shared/database.ts'
import type { RelayAuthority } from '../shared/relay-http.ts'
import { TeamClient, TeamError, type Credentials, type Snapshot, type User } from '../shared/team.ts'
import { dingTalkLogin } from './dingtalk.ts'
import type { OpenBrowser } from './dingtalk-browser.ts'

export type SignIn = Credentials | { attempt: string }
export type TeamIdentity = { user: User; client: TeamClient }

export const staleLogin = () => new TeamError(409, 'session_changed', '团队登录状态已变化')

async function handoffDirectory(client: TeamClient, signal: AbortSignal) {
  try {
    return await client.snapshot({ agentAccess: true }, signal)
  } catch (error) {
    if (signal.aborted || (error instanceof TeamError && error.status === 401)) throw staleLogin()
    throw new TeamError(503, 'sync_failed', '暂时无法同步团队通讯录，请重试或使用账号密码登录')
  }
}

/** The desktop gate and the host share the same relay-scoped login. Only
 * trusted Node code opens a client; neither caller needs the raw token. */
export class TeamLogin {
  readonly relay: string
  readonly #db: DatabaseSync
  readonly #guest: TeamClient
  readonly #openBrowser: OpenBrowser
  readonly #authority?: RelayAuthority

  constructor(db: DatabaseSync, relay: string, openBrowser: OpenBrowser, authority?: RelayAuthority) {
    this.#db = db
    this.#authority = authority
    this.#guest = new TeamClient(relay, undefined, authority)
    this.#openBrowser = openBrowser
    this.relay = new URL(relay).href.replace(/\/$/, '')
    db.exec(`
      CREATE TABLE IF NOT EXISTS local_team (
        relay TEXT PRIMARY KEY, handle TEXT NOT NULL, displayName TEXT NOT NULL, token TEXT NOT NULL
      ) STRICT;
    `)
  }

  saved(): TeamIdentity | undefined {
    const saved = this.#db.prepare('SELECT handle, displayName, token FROM local_team WHERE relay = ?')
      .get(this.relay) as (User & { token: string }) | undefined
    if (!saved) return
    const { token, ...user } = saved
    return { user, client: new TeamClient(this.relay, token, this.#authority) }
  }

  // The grant table references local_team ON DELETE CASCADE. No task consent
  // survives a sign-out; refreshing this login never touches either table.
  clear() {
    this.#db.prepare('DELETE FROM local_team WHERE relay = ?').run(this.relay)
  }

  async methods() {
    try { return await this.#guest.loginMethods(AbortSignal.timeout(4000)) }
    catch { return { password: true, dingtalk: false } as const }
  }

  async signIn<T>(input: SignIn, signal: AbortSignal, prepare: (login: TeamIdentity, snapshot: Snapshot | null) => T) {
    const handoff = 'attempt' in input
    const session = handoff
      ? await dingTalkLogin(this.#guest, this.relay, this.#openBrowser, signal)
      : await this.#guest.login(input)
    const client = new TeamClient(this.relay, session.token, this.#authority)
    try {
      // A cancelled handoff never publishes a login, stream or task queue.
      const directory = handoff && !signal.aborted ? await handoffDirectory(client, signal) : null
      if (signal.aborted || (directory && directory.me.handle !== session.user.handle)) throw staleLogin()
      return transaction(this.#db, () => {
        this.#db.prepare('INSERT INTO local_team (relay, handle, displayName, token) VALUES (?, ?, ?, ?)')
          .run(this.relay, session.user.handle, session.user.displayName, session.token)
        return prepare({ user: session.user, client }, directory)
      })
    } catch (error) {
      await client.logout().catch(() => {})
      throw error
    }
  }
}
