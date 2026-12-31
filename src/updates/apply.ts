import { spawn } from 'node:child_process'
import { lstat, readFile, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { kernelRoot, packagedRelayUrl, packagedRuntime, packagedUpdatePublicKey, packagedWindowsCertSha256 } from '../kernel.ts'
import { desktopReleaseId, verifyDesktopManifest } from '../shared/desktop-release.ts'
import { remoteRelayUrl, sparkEnvironment } from '../shared/environment.ts'
import { relayAuthority } from '../shared/relay-ca.ts'
import { compareVersions } from '../shared/release.ts'
import { claimHome } from '../studio/home.ts'
import { changed, desktopManifest, invalid, updateChannel } from './channel.ts'
import { discard, localTarget, type Stage, stagePaths, verifyStage } from './desktop.ts'
import { recordFailure, type UpdateFailure } from './feedback.ts'
import { guardLocation, installation, installedVersion, replaceMac, replaceWindows } from './installers.ts'
import { installed, selectedRelease } from './store.ts'

type Request = Stage & { id: string }

// The runner comes from the verified runtime, not from the download.
// No command-line install mode, paths or release URLs are accepted.
async function receive() {
  const answer = Promise.withResolvers<unknown>()
  const cancel = () => answer.reject(invalid())
  const deadline = setTimeout(cancel, 15_000)
  process.once('message', answer.resolve)
  process.once('disconnect', cancel)
  try { return await answer.promise }
  finally {
    clearTimeout(deadline)
    process.off('disconnect', cancel)
  }
}

async function waitForExit(pid: number) {
  for (let attempts = 0; attempts < 300; attempts++) {
    try { process.kill(pid, 0) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
      throw error
    }
    await delay(100)
  }
  throw invalid()
}

export async function reserveUpdate(parent: number, home: string, stage: Stage) {
  let reason: UpdateFailure = 'parent'
  try {
    await waitForExit(parent)
    reason = 'lock'
    return claimHome(home)
  } catch (error) {
    recordFailure(home, stage, reason)
    discard(home, stage)
    throw error
  }
}

function openDesktop(executable: string, home: string, stage: Stage, candidate: boolean) {
  const child = spawn(executable, [], {
    cwd: home, stdio: 'ignore', detached: true,
    env: {
      ...process.env, SPARK_UPDATE_EXPECTED: stage.manifest.version,
      SPARK_UPDATE_RECEIPT: candidate ? stage.nonce : undefined,
    },
  })
  let failed = false
  child.once('error', () => { failed = true })
  child.unref()
  return { child, failed: () => failed }
}

async function relaunch(executable: string, home: string, stage: Stage) {
  const receipt = join(stagePaths(home, stage).directory, 'ready')
  const { child, failed } = openDesktop(executable, home, stage, true)
  // Do not switch files underneath an unresponsive or independently
  // launched instance. Without a positive receipt keep the backup.
  for (let attempts = 0; attempts < 1000; attempts++) {
    await delay(100)
    const file = await lstat(receipt).catch(() => undefined)
    if (file?.isFile() && file.nlink === 1 && file.size < 64 &&
        await readFile(receipt, 'utf8').catch(() => undefined) === stage.manifest.version) {
      await unlink(receipt).catch(() => {})
      return 'ready' as const
    }
    if (failed() || child.signalCode !== null || child.exitCode !== null) {
      if (child.exitCode === 0) return 'unknown' as const
      if (child.exitCode === 31) return 'offline' as const
      if (child.exitCode === 32) return 'session' as const
      return 'host' as const
    }
  }
  return 'unknown' as const
}

async function run() {
  const target = localTarget()
  const home = process.env.SPARK_HOME
  if (!packagedRuntime || !target || !home || !isAbsolute(home) || !process.send || !process.connected ||
    !import.meta.url.endsWith('.js') || process.argv.length !== 2 || process.execArgv.length) throw invalid()
  const parent = process.ppid
  const request = await receive() as Request
  const { studio } = sparkEnvironment(process.env, join(home, '.env'))
  const key = studio.SPARK_UPDATE_PUBLIC_KEY || packagedUpdatePublicKey
  if (!key) throw invalid()
  const manifest = verifyDesktopManifest(request.manifest, key, target)
  const current = await installedVersion(kernelRoot)
  if (desktopReleaseId(manifest) !== request.id || compareVersions(manifest.version, current) <= 0) throw invalid()
  const stage = { nonce: request.nonce, manifest }
  stagePaths(home, stage)
  const { app, executable } = installation(kernelRoot, target, process.env.LOCALAPPDATA)
  const remote = remoteRelayUrl(studio, packagedRelayUrl)
  const committed = receive()
  process.send('ready')
  if (await committed !== 'commit') throw invalid()
  process.disconnect()
  let lock = await reserveUpdate(parent, home, stage)
  let problem: UpdateFailure = 'install'
  const launch = async () => {
    lock.close()
    const result = await relaunch(executable, home, stage)
    if (result === 'ready') return result
    if (result !== 'unknown') {
      // Only switch back after the failed candidate has exited, and only
      // if a different instance has not already acquired this home.
      try {
        lock = claimHome(home)
        problem = result
        return 'failed' as const
      } catch { /* Keep both installations if another instance is alive. */ }
    }
    recordFailure(home, stage, 'unknown')
    return 'unknown' as const
  }
  try {
    const safeLocation = () => guardLocation(app, [
      home, process.env.SPARK_ENV_FILE, studio.SPARK_WORKSPACE, studio.SPARK_RELAY_CA_FILE,
    ])
    const beforeInstall = async () => {
      await safeLocation()
      await verifyStage(home, stage)
      if (await installedVersion(kernelRoot) !== current) throw changed()
      const saved = installed(home)
      const active = selectedRelease(saved, key, current)
      if (saved?.pending || (active && compareVersions(manifest.version, active.manifest.version) <= 0)) throw changed()
      // An embedded relay stops with the service; it was checked just before
      // handoff. An independent relay can also revoke during shutdown/copy.
      if (remote) {
        const read = updateChannel(remote, relayAuthority(remote, studio.SPARK_RELAY_CA_FILE))
        const latest = await desktopManifest(read, key, target, AbortSignal.timeout(8000))
        if (!latest || desktopReleaseId(latest) !== request.id) throw changed()
      }
    }
    await safeLocation()
    const installer = await verifyStage(home, stage)
    if (target === 'darwin-arm64') {
      await replaceMac(app, installer, current, manifest.version, beforeInstall, launch)
    } else {
      await replaceWindows(app, installer, current, manifest.version, beforeInstall, launch, packagedWindowsCertSha256)
    }
  } catch {
    recordFailure(home, stage, problem)
    // A restored application is not another activation candidate. Let it
    // display the real login or recovery state even while the relay is down.
    if (lock.isOpen && await installedVersion(kernelRoot) === current) {
      lock.close()
      openDesktop(executable, home, stage, false)
    }
  } finally {
    if (lock.isOpen) lock.close()
    discard(home, stage)
  }
}

if (import.meta.main) {
  try { await run() }
  catch {
    if (process.connected) process.disconnect()
    process.exitCode = 1
  }
}
