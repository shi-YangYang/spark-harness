import { desktopReleaseId } from '../shared/desktop-release.ts'
import type { RelayAuthority } from '../shared/relay-http.ts'
import { releaseId, verifyRelease } from '../shared/release.ts'
import type { UpdateState, UpdateVersion } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'
import {
  changed, type Channels, chooseUpdate, desktopManifest, invalid, storage, updateChannel, workbenchManifest, workbenchPackage,
} from './channel.ts'
import { discard, stageDesktop, verifyStage, type DesktopActions, type Stage } from './desktop.ts'
import type { LaunchUpdates } from './launcher.ts'
import { select, supportsRelayCA } from './store.ts'

type Job = { id: string; controller: AbortController; prior: UpdateState; stage?: Stage }

export function createUpdates(home: string, relay: string, launch: LaunchUpdates, notify: () => void,
  desktop?: DesktopActions, authority?: RelayAuthority) {
  let { source, current, retained } = launch
  const { mode } = launch
  const installed = current.version
  const read = updateChannel(relay, authority)
  const stop = new AbortController()
  const details = () => ({ version: current.version, mode, ...(desktop && { desktopVersion: installed }) })
  // A retained pre-upgrade launcher may still report a redundant success line.
  const startup = desktop?.startup ?? (launch.startup === '已更新至 ' + current.version + '。' ? undefined : launch.startup)
  let state: UpdateState = { ...details(), status: 'disabled', startup }
  let releases: Channels | undefined
  let beforePending: UpdateState
  let job: Job | undefined

  function publish(next: UpdateState) {
    state = next
    if (!stop.signal.aborted) notify()
    return state
  }

  function ready() {
    if (!source || stop.signal.aborted) throw new TeamError(409, 'update_disabled', '在线更新未启用。')
    if (state.status === 'checking' || job || state.pending) {
      throw new TeamError(409, 'update_busy', '更新正在进行或等待重启。')
    }
    return source
  }

  function failure(error: unknown) {
    return error instanceof TeamError ? error : storage()
  }

  function result(startup?: string) {
    if (!source) return publish({ ...details(), startup, status: 'disabled' })
    if (!releases) return publish({ ...state, ...details(), startup })
    try {
      const available = chooseUpdate(releases, (retained ?? current).version, source.runtime, installed)
      return publish({ ...details(), startup, available, status: available ? 'available' : 'current' })
    } catch (error) {
      return publish({ ...details(), startup, status: 'error', message: failure(error).message })
    }
  }

  async function check() {
    const { publicKey } = ready()
    releases = undefined
    publish({ ...details(), startup: state.status === 'disabled' ? state.startup : undefined, status: 'checking' })
    const [small, full] = await Promise.allSettled([
      workbenchManifest(read, publicKey, stop.signal),
      desktop && desktopManifest(read, publicKey, desktop.target, stop.signal),
    ])
    releases = {
      workbench: small.status === 'fulfilled' ? small.value : undefined,
      desktop: full.status === 'fulfilled' ? full.value : undefined,
      error: full.status === 'rejected' ? full.reason : small.status === 'rejected' ? small.reason : undefined,
    }
    return result(state.startup)
  }

  // Re-evaluate BOTH channels after the first authenticated workbench starts.
  // It may be newer than the base, or an older saved selection may have failed.
  function activate(selected: LaunchUpdates) {
    current = selected.current
    retained = selected.retained
    source = selected.source
    return result(desktop?.startup ?? selected.startup)
  }

  function persist(pending: string | null, bytes?: Buffer) {
    stop.signal.throwIfAborted()
    try { select(home, { current: (retained ?? current).id, pending }, bytes) }
    catch (error) { throw failure(error) }
  }

  function stage(prior: UpdateState, target: UpdateVersion, bytes: Buffer) {
    persist(target.id, bytes)
    job = undefined
    beforePending = prior
    return publish({ ...details(), status: 'pending', pending: { id: target.id, version: target.version } })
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
    publish({ ...details(), status: 'error', message: problem.message })
    throw problem
  }

  async function pinnedDesktop(active: Job) {
    const manifest = await desktopManifest(read, source!.publicKey, desktop!.target, active.controller.signal)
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
    publish({ ...active.prior, message: undefined, status: 'pending',
      pending: { id: active.id, version: manifest.version, kind: 'desktop' } })
  }

  async function install(id: string) {
    const trust = ready()
    const prior = state
    const target = prior.available
    if (mode !== 'production' || !target || id !== target.id) throw changed()
    const active: Job = job = { id, prior, controller: new AbortController() }
    const { signal } = active.controller
    publish({ ...prior, message: undefined, status: 'installing' })
    try {
      if (target.kind === 'desktop') {
        if (!desktop || !releases?.desktop) throw changed()
        const accepted = await desktop.confirm('download', releases.desktop, signal)
        signal.throwIfAborted()
        if (!accepted) return cancel(id)
        await desktop.authorize(signal)
        signal.throwIfAborted()
        // A large transfer outlives the RPC. Only this login can cancel or commit it.
        publish({ ...state, progress: 0 })
        void download(active).catch(error => {
          if (job !== active) return
          release(active)
          publish({ ...details(), status: 'error', message: failure(error).message })
        })
        return state
      }
      const pinned = async () => {
        const manifest = await workbenchManifest(read, trust.publicKey, signal)
        signal.throwIfAborted()
        if (!manifest || releaseId(manifest) !== id) throw changed()
      }
      await pinned()
      const bytes = await workbenchPackage(read, id, target.size, signal)
      let workbench
      try { workbench = verifyRelease(bytes, trust.publicKey) }
      catch { throw invalid() }
      if (workbench.id !== id) throw changed()
      if (authority && !supportsRelayCA(workbench)) {
        throw new TeamError(409, 'update_runtime', '此工作台不支持中转私有 CA，请选择更新的版本。')
      }
      await pinned()
      signal.throwIfAborted()
      return stage(prior, target, bytes)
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
      job = undefined // Ownership transferred to the trusted shell, never to the signed workbench.
      return state
    } catch (error) { return failed(active, error) }
  }

  function cancel(id: string) {
    if (job?.id === id) {
      const prior = job.prior
      release(job)
      return publish({ ...prior, startup: undefined, message: '已撤销更新。' })
    }
    if (state.pending?.id !== id || state.pending.kind === 'desktop') throw changed()
    persist(null)
    return publish({ ...beforePending, startup: undefined, message: '已撤销更新。' })
  }

  return {
    state: () => state, activate, check, install, cancel, restart,
    deactivate() {
      if (stop.signal.aborted) return
      if (job) cancel(job.id)
      else if (state.pending && !state.pending.kind) {
        try { cancel(state.pending.id) }
        catch { publish({ ...state, message: storage().message }) }
      }
    },
    close() {
      stop.abort()
      if (job) release(job)
    },
  }
}
