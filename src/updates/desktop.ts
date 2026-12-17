import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { packagedRuntime } from '../kernel.ts'
import {
  desktopReleaseId, desktopTargets, desktopVersion, installerName, type DesktopManifest, type DesktopTarget,
  verifyDesktopInstaller,
} from '../shared/desktop-release.ts'
import { TeamError } from '../shared/team.ts'
import { downloadInstaller, invalid, type UpdateChannel } from './channel.ts'
import { takeFailure } from './feedback.ts'

export type Stage = { nonce: string; manifest: DesktopManifest }
export type DesktopActions = {
  target: DesktopTarget
  startup?: string
  confirm(action: 'download' | 'restart', manifest: DesktopManifest, signal: AbortSignal): Promise<boolean>
  authorize(signal: AbortSignal): Promise<void>
  apply(stage: Stage): void
}

export function stagePaths(home: string, { nonce, manifest }: Stage) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(nonce)) throw invalid()
  const directory = join(home, '.spark-desktop-' + nonce)
  return { directory, path: join(directory, installerName(manifest.version, manifest.target)) }
}

export function discard(home: string, stage: Stage) {
  const { directory, path } = stagePaths(home, stage)
  try {
    if (!lstatSync(directory).isDirectory()) return
    unlinkSync(path)
  } catch { /* No file was created, or it is no longer accessible. */ }
  try { rmdirSync(directory) } catch { /* Never recursively remove unknown files. */ }
}

export async function verifyStage(home: string, stage: Stage) {
  const { directory, path } = stagePaths(home, stage)
  try {
    if (!lstatSync(directory).isDirectory()) throw invalid()
    await verifyDesktopInstaller(path, stage.manifest)
  } catch { throw invalid() }
  return path
}

export async function stageDesktop(home: string, read: UpdateChannel, manifest: DesktopManifest, signal: AbortSignal,
  progress: (bytes: number) => void) {
  const stage = { nonce: randomUUID(), manifest }
  const { directory, path } = stagePaths(home, stage)
  mkdirSync(directory, { mode: 0o700 })
  try {
    await downloadInstaller(read, manifest, path, signal, progress)
    signal.throwIfAborted()
    await verifyStage(home, stage)
    return stage
  } catch (error) {
    discard(home, stage)
    throw error
  }
}

export function localTarget() {
  return desktopTargets.find(target => target === process.platform + '-' + process.arch)
}

// Only the verified service owned by the packaged Electron parent can ask
// for consent or a restart. The Web Profile has a different IPC channel.
export function desktopActions(installed: string, authorize: DesktopActions['authorize']): DesktopActions | undefined {
  const target = localTarget()
  if (!target || !packagedRuntime || !process.send || !import.meta.url.endsWith('.js')) return
  const expected = desktopVersion.safeParse(process.env.SPARK_UPDATE_EXPECTED)
  const startup = takeFailure(process.env.SPARK_HOME!, installed) ?? (expected.success && expected.data !== installed ?
    '未能安装整应用 ' + expected.data + '，当前版本为 ' + installed + '。请检查更新、磁盘空间和安装权限。' : undefined)

  return {
    target, startup, authorize,
    async confirm(action, manifest, signal) {
      signal.throwIfAborted()
      const request = randomUUID()
      const answer = Promise.withResolvers<boolean>()
      const receive = (message: { request?: string; approved?: boolean }) => {
        if (message?.request === request) answer.resolve(message.approved === true)
      }
      const aborted = () => answer.resolve(false)
      process.on('message', receive)
      signal.addEventListener('abort', aborted, { once: true })
      try {
        process.send!({ sparkUpdate: action, request, id: desktopReleaseId(manifest),
          version: manifest.version, size: manifest.size, notes: manifest.notes },
        (error: Error | null) => { if (error) answer.reject(error) })
        return await answer.promise
      } finally {
        process.off('message', receive)
        signal.removeEventListener('abort', aborted)
      }
    },
    apply(stage) {
      if (!process.connected) throw new TeamError(409, 'update_closed', '工作台已关闭。')
      process.send!({ sparkUpdate: 'apply', id: desktopReleaseId(stage.manifest), ...stage })
    },
  }
}
