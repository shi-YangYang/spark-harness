import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { relayAuthority } from '../shared/relay-ca.ts'
import type { DesktopAccessState as AccessState } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'
import { createUpdates } from '../updates/client.ts'
import { desktopActions } from '../updates/desktop.ts'
import { baseUpdates, launchWorkbench, type Workbench } from '../updates/launcher.ts'
import { legacyControls, legacyState } from '../updates/legacy.ts'
import { systemBrowser } from './dingtalk-browser.ts'
import { startNativeStudio, type StudioOptions } from './index.ts'
import { connectNative, type NativeConnection } from './native-connection.ts'
import { TeamLogin, staleLogin, type SignIn, type TeamIdentity } from './team-login.ts'

type Live = {
  login: TeamIdentity; grant: string; host: NativeConnection; checked: number; timer: NodeJS.Timeout
}
const unavailable = '无法连接团队，请检查网络后重试。'
const startFailed = '无法打开工作台，请检查应用配置后重试。'
const expired = '登录已失效，请重新登录。'
const cleanupFailed = '本机登录记录清理失败，请检查本机存储。'
const unconfirmed = '本机已退出，未能确认团队会话已撤销。'
const busy = () => new TeamError(409, 'login_busy', '正在登录，请稍候。')
const ok = { ok: true } as const

function invalid(error: unknown) {
  return error instanceof TeamError && (error.status === 401 || error.code === 'session_changed')
}

async function verify({ client, user }: TeamIdentity, signal: AbortSignal) {
  try {
    const handle = await client.identity(AbortSignal.any([signal, AbortSignal.timeout(6000)]))
    if (handle !== user.handle) throw staleLogin()
  } catch (error) {
    if (invalid(error)) throw staleLogin()
    throw new TeamError(503, 'offline', unavailable)
  }
}

function loginFailure(error: unknown, handoff: boolean) {
  if (error instanceof TeamError) {
    // Only the validated DingTalk handoff supplies its own local messages.
    if (handoff && (error.code.startsWith('dingtalk_') || error.code === 'account_disabled')) return error
    if (error.status === 401) return new TeamError(401, 'credentials', '账号或密码不正确。')
    if (error.status === 429) return new TeamError(429, 'busy', '登录请求较多，请稍后重试。')
    return new TeamError(503, 'offline', unavailable)
  }
  return new TeamError(500, 'login_failed', '无法保存登录，请检查本机存储。')
}

/** One home reservation, one confirmed workbench version, and at most one
 * live native host. A browser cookie alone cannot establish a team identity. */
export class DesktopAccess {
  readonly updates: ReturnType<typeof createUpdates>
  readonly #options: StudioOptions
  readonly #login: TeamLogin
  readonly #onLock: (status: AccessState['status']) => void
  readonly #stop = new AbortController()
  readonly #stopped = Promise.withResolvers<void>()
  #selection?: Workbench
  #menu?: ReturnType<typeof legacyControls>
  #state: AccessState
  #live?: Live
  #draining = Promise.resolve()
  #revoking?: Promise<boolean>
  #cleanupFailed = false
  #opening?: { attempt?: string; controller: AbortController; done: Promise<void> }

  constructor(options: StudioOptions, db: DatabaseSync, onLock: (status: AccessState['status']) => void) {
    this.#options = options
    this.#onLock = onLock
    const env = options.env ?? process.env
    const authority = relayAuthority(options.relay, env.SPARK_RELAY_CA_FILE)
    this.#login = new TeamLogin(db, options.relay, systemBrowser(env.HOME || env.USERPROFILE), authority)
    this.#state = { status: this.#login.saved() ? 'resume' : 'signin' }
    const launch = baseUpdates(env.SPARK_UPDATE_PUBLIC_KEY)
    const desktop = desktopActions(launch.current.version, async signal => {
      const live = this.#live
      if (!live) throw staleLogin()
      try { await verify(live.login, signal) }
      catch (error) {
        if (invalid(error)) this.#lock(live, { status: 'expired', message: expired })
        throw error
      }
      if (live !== this.#live) throw staleLogin()
    })
    this.updates = createUpdates(options.home, options.relay, launch, () => {
      this.#live?.host.notify()
      this.#menu?.refresh()
    }, desktop, authority)
    if (launch.source) void this.updates.check()
  }

  async state() {
    // The previous page is already locked. Let its sign-out result follow
    // the user to the login page, even when the request itself was closed.
    await this.#revoking
    return this.#state
  }
  get active() { return !!this.#live }

  native(grant: string | undefined) {
    if (grant && grant === this.#live?.grant) return this.#live.host
  }

  methods() { return this.#login.methods({ reportUnavailable: true }) }

  async #start(signal: AbortSignal) {
    const options = { ...this.#options, port: 0, signal }
    if (this.#selection) return startNativeStudio(options, this.#selection)
    const env = options.env ?? process.env
    const selected = await launchWorkbench(options.home, env.SPARK_UPDATE_PUBLIC_KEY, signal, async workbench => {
      const app = await startNativeStudio(options, workbench)
      // A sign-out tears down the host, not the application. Keep signed files
      // and the selected version pinned until actual exit, including relogins.
      return { app, workbench, close: app.close, stopped: this.#stopped.promise }
    }, {
      privateCA: !!env.SPARK_RELAY_CA_FILE,
      activating: this.updates.state().desktopVersion === process.env.SPARK_UPDATE_EXPECTED && !!process.env.SPARK_UPDATE_EXPECTED,
    })
    this.#selection = selected.workbench
    this.updates.activate(selected.workbench.updates)
    return selected.app
  }

  #lock(live: Live, state: AccessState) {
    if (live !== this.#live) return
    this.#live = undefined
    this.#onLock(state.status)
    this.#menu?.close()
    this.#menu = undefined
    this.updates.deactivate()
    clearInterval(live.timer)
    this.#state = state
    this.#draining = live.host.close()
    if (state.status === 'expired') this.#clear()
  }

  #clear() {
    try {
      this.#login.clear()
      this.#cleanupFailed = false
    } catch {
      this.#cleanupFailed = true
      this.#state = { status: 'failed', message: cleanupFailed }
    }
  }

  async #heartbeat(live: Live) {
    if (this.#live !== live) return
    try {
      await verify(live.login, this.#stop.signal)
      live.checked = Date.now()
    } catch (error) {
      if (invalid(error)) this.#lock(live, { status: 'expired', message: expired })
      // A short interruption must not discard work or erase the saved login.
      else if (Date.now() - live.checked >= 45_000) this.#lock(live, { status: 'offline', message: unavailable })
    }
  }

  async enter(input: SignIn | undefined, owner: AbortSignal, agent: string) {
    if (this.#live || this.#opening || this.#revoking || this.#stop.signal.aborted || owner.aborted) throw busy()
    if (this.#cleanupFailed) throw new TeamError(500, 'local_cleanup_failed', cleanupFailed)
    const saved = this.#login.saved()
    if (input ? !!saved : !saved) throw staleLogin()
    const attempt = input && 'attempt' in input ? input.attempt : undefined
    const controller = new AbortController()
    const done = Promise.withResolvers<void>()
    const signal = AbortSignal.any([owner, this.#stop.signal, controller.signal])
    this.#opening = { attempt, controller, done: done.promise }
    let app: Awaited<ReturnType<typeof startNativeStudio>> | undefined
    let login: TeamIdentity | undefined
    let host: NativeConnection | undefined
    try {
      await this.#draining
      signal.throwIfAborted()
      if (saved) {
        login = saved
        await verify(login, signal)
      } else {
        login = await this.#login.signIn(input!, signal, identity => identity)
      }
      signal.throwIfAborted()
      app = await this.#start(signal)
      // A disable, password reset or logout while the kernel loaded wins.
      await verify(login, signal)
      signal.throwIfAborted()
      const expire = () => this.#lock(live, { status: 'expired', message: expired })
      const fail = () => this.#lock(live, { status: 'failed', message: startFailed })
      const legacy = this.#selection?.legacyUpdates === true
      const updates = legacy ? () => legacyState(this.updates.state()) : this.updates.state
      host = await connectNative(app, agent, signal, updates, expire, fail, legacy)
      signal.throwIfAborted()
      const live: Live = {
        login, host, grant: randomBytes(32).toString('base64url'), checked: Date.now(),
        timer: setInterval(() => void this.#heartbeat(live), 15_000),
      }
      this.#live = live
      if (legacy && this.updates.state().desktopVersion) this.#menu = legacyControls(this.updates)
      void app.locked.then(expire)
      void app.stopped.then(fail)
      return live.grant
    } catch (error) {
      if (host) await host.close()
      else await app?.close()
      if (signal.aborted) {
        if (login && !saved) {
          this.#clear()
          await login.client.logout(AbortSignal.timeout(3000)).catch(() => {})
        }
        throw staleLogin()
      }
      if (!login) throw loginFailure(error, !!attempt)
      if (invalid(error)) {
        this.#state = { status: 'expired', message: expired }
        this.#clear()
        throw new TeamError(401, 'expired', expired)
      }
      if (error instanceof TeamError && error.code === 'offline') {
        this.#state = { status: 'offline', message: unavailable }
        throw error
      }
      this.#state = { status: 'failed', message: startFailed }
      throw new TeamError(503, 'start_failed', startFailed)
    } finally {
      this.#opening = undefined
      done.resolve()
    }
  }

  cancel(attempt: string) {
    if (this.#opening?.attempt === attempt) this.#opening.controller.abort()
    return ok
  }

  async logout() {
    if (this.#opening || this.#revoking) throw busy()
    const login = this.#live?.login ?? this.#login.saved()
    this.#state = { status: 'signin' }
    if (this.#live) this.#lock(this.#live, this.#state)
    this.#clear()
    this.#revoking = login ? login.client.logout(AbortSignal.timeout(3000)).then(() => true, invalid) : Promise.resolve(true)
    const confirmed = await this.#revoking
    this.#revoking = undefined
    if (this.#cleanupFailed) throw new TeamError(500, 'local_cleanup_failed', cleanupFailed)
    if (!confirmed) {
      this.#state = { status: 'signin', message: unconfirmed }
      throw new TeamError(503, 'local_logout', unconfirmed)
    }
    return ok
  }

  async close() {
    this.#stop.abort()
    this.updates.close()
    if (this.#live) this.#lock(this.#live, this.#state)
    await this.#opening?.done
    await this.#revoking
    await this.#draining
    this.#stopped.resolve()
  }
}
