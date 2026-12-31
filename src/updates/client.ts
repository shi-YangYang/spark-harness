import { desktopReleaseId, type DesktopManifest } from '../shared/desktop-release.ts'
import type { RelayAuthority } from '../shared/relay-http.ts'
import { compareVersions, parseReleasePublicKey } from '../shared/release.ts'
import type { UpdateState } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'
import { changed, desktopManifest, storage, updateChannel } from './channel.ts'
import { discard, stageDesktop, verifyStage, type DesktopActions, type Stage } from './desktop.ts'

type Installation = Pick<UpdateState, 'mode' | 'version'> & { publicKey?: string }
type Job = { id: string; controller: AbortController; prior: UpdateState; stage?: Stage }

// Only the installed desktop owns an update channel. Its version stays fixed
// across logins until a verified replacement starts a new process.
export function createUpdates(home: string, relay: string, { version, mode, publicKey }: Installation, notify: () => void,
  desktop?: DesktopActions, authority?: RelayAuthority) {
  const read = updateChannel(relay, authority)
  const stop = new AbortController()
  const details = { version, mode }
  let state: UpdateState = { ...details, status: 'disabled', startup: desktop?.startup }
  let offer: DesktopManifest | undefined
  let job: Job | undefined

  function source() {
    if (mode !== 'production' || !desktop || !publicKey) return
    try { parseReleasePublicKey(publicKey) }
    catch {
      state.startup ??= '无法启用更新，请检查发行公钥与本机安装。'
      return
    }
    return { desktop, latest: (signal: AbortSignal) => desktopManifest(read, publicKey, desktop.target, signal) }
  }
  const channel = source()

  function publish(next: UpdateState) {
    state = next
    if (!stop.signal.aborted) notify()
    return state
  }

  function ready() {
    if (!channel || stop.signal.aborted) throw new TeamError(409, 'update_disabled', '在线更新未启用。')
    if (state.status === 'checking' || job || state.pending) {
      throw new TeamError(409, 'update_busy', '更新正在进行或等待重启。')
    }
    return channel
  }

  function failure(error: unknown) {
    return error instanceof TeamError ? error : storage()
  }

  async function check() {
    const { latest } = ready()
    const startup = state.status === 'disabled' ? state.startup : undefined
    offer = undefined
    publish({ ...details, startup, status: 'checking' })
    try {
      const manifest = await latest(stop.signal)
      if (!manifest || compareVersions(manifest.version, version) <= 0) {
        return publish({ ...details, startup, status: 'current' })
      }
      offer = manifest
      const available = { id: desktopReleaseId(manifest), version: manifest.version, notes: manifest.notes, size: manifest.size }
      return publish({ ...details, startup, available, status: 'available' })
    } catch (error) {
      return publish({ ...details, startup, status: 'error', message: failure(error).message })
    }
  }

  function release(active: Job) {
    job = undefined
    active.controller.abort()
    if (active.stage) discard(home, active.stage)
  }

  function failed(active: Job, error: unknown) {
    if (job !== active) return state
    release(active)
    const problem = failure(error)
    publish({ ...details, status: 'error', message: problem.message })
    throw problem
  }

  async function pinnedDesktop(active: Job) {
    const manifest = await channel!.latest(active.controller.signal)
    active.controller.signal.throwIfAborted()
    if (!manifest || desktopReleaseId(manifest) !== active.id) throw changed()
    return manifest
  }

  async function download(active: Job) {
    const { signal } = active.controller
    const manifest = await pinnedDesktop(active)
    const file = await stageDesktop(home, read, manifest, signal, progress => {
      if (job === active) publish({ ...state, progress })
    })
    if (job !== active) return discard(home, file)
    active.stage = file
    await pinnedDesktop(active)
    signal.throwIfAborted()
    publish({ ...active.prior, message: undefined, status: 'pending', pending: { id: active.id, version: manifest.version } })
  }

  async function install(id: string) {
    const { desktop } = ready()
    const prior = state
    if (!offer || id !== prior.available?.id) throw changed()
    const active: Job = job = { id, prior, controller: new AbortController() }
    const { signal } = active.controller
    publish({ ...prior, message: undefined, status: 'installing' })
    try {
      const accepted = await desktop.confirm('download', offer, signal)
      signal.throwIfAborted()
      if (!accepted) return cancel(id)
      await desktop.authorize(signal)
      signal.throwIfAborted()
      // A large transfer outlives the RPC. Only this login can cancel or commit it.
      publish({ ...state, progress: 0 })
      void download(active).catch(error => {
        if (job !== active) return
        release(active)
        publish({ ...details, status: 'error', message: failure(error).message })
      })
      return state
    } catch (error) { return failed(active, error) }
  }

  async function restart(id: string) {
    const active = job
    if (!desktop || !active?.stage || active.id !== id || state.status !== 'pending') throw changed()
    const { signal } = active.controller
    const pending = state
    publish({ ...state, status: 'restarting' })
    try {
      const accepted = await desktop.confirm('restart', active.stage.manifest, signal)
      signal.throwIfAborted()
      if (!accepted) return publish(pending)
      await verifyStage(home, active.stage)
      await pinnedDesktop(active)
      await desktop.authorize(signal)
      signal.throwIfAborted()
      desktop.apply(active.stage)
      job = undefined // Ownership transferred to the trusted shell.
      return state
    } catch (error) { return failed(active, error) }
  }

  function cancel(id: string) {
    if (!job || job.id !== id) throw changed()
    const prior = job.prior
    release(job)
    return publish({ ...prior, startup: undefined, message: '已撤销更新。' })
  }

  return {
    state: () => state, enabled: !!channel, check, install, cancel, restart,
    deactivate() {
      if (!stop.signal.aborted && job) cancel(job.id)
    },
    close() {
      stop.abort()
      if (job) release(job)
    },
  }
}
