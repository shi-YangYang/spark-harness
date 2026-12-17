import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { kernelLayout } from '../kernel.ts'
import { compareVersions, parseReleasePublicKey, verifyRelease } from '../shared/release.ts'
import type { UpdateState, UpdateVersion } from '../shared/studio.ts'
import { runtimeFingerprint } from './runtime.ts'
import { builtin, installed, select, selectedRelease, supportsRelayCA } from './store.ts'

export type LaunchUpdates = {
  mode: UpdateState['mode']
  current: UpdateVersion
  /** A newer signed selection temporarily unavailable on this runtime. */
  retained?: UpdateVersion
  source?: { publicKey: string; runtime: string }
  startup?: string
}
export type Workbench = { studio?: string; updates: LaunchUpdates; legacyUpdates?: boolean }

const development = import.meta.url.endsWith('.ts')
const installation = {
  root: fileURLToPath(new URL(development ? '../../' : '../../../', import.meta.url)),
  mode: (development ? 'development' : 'production') as UpdateState['mode'],
}

function extract(home: string, root: string, release: ReturnType<typeof verifyRelease>) {
  const directory = mkdtempSync(join(home, '.spark-update-'))
  // Remove the private tree itself. Recursive rm unlinks directory links and
  // junctions, without ever walking into the installation they point at.
  const remove = () => rmSync(directory, { force: true, recursive: true })
  try {
    const { name, type, exports, dsh } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const metadata = { name, type, version: release.manifest.version, exports, dsh }
    writeFileSync(join(directory, 'package.json'), JSON.stringify(metadata), { flag: 'wx', mode: 0o600 })
    for (const [path, bytes] of release.files) {
      const file = join(directory, path)
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
    }
    symlinkSync(kernelLayout(root).kernel, join(directory, 'dist', 'kernel'), 'junction')
    symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'), 'junction')
    return { studio: join(directory, 'dist', 'src', 'studio'), remove }
  } catch (error) {
    remove()
    throw error
  }
}

/** Public update discovery can start before the first authenticated host.
 * Never activate an installation merely to find out what it could run. */
export function baseUpdates(publicKey: string | undefined, { root, mode } = installation): LaunchUpdates {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const current = { id: builtin, version }
  if (!publicKey) return { mode, current }

  try {
    parseReleasePublicKey(publicKey)
    return { mode, current, source: { publicKey, runtime: runtimeFingerprint(root) } }
  } catch {
    return { mode, current, startup: '无法启用更新，请检查发行公钥与本机安装。' }
  }
}

/** Keep the launcher, relay and kernel fixed. Never import a downloaded module in the parent process. */
export async function launchWorkbench<T extends { stopped: Promise<void>; close(): Promise<void> }>(
  home: string, publicKey: string | undefined, signal: AbortSignal | undefined,
  start: (workbench: Workbench) => Promise<T>,
  { root = installation.root, mode = installation.mode, privateCA = false, activating = false }:
    Partial<typeof installation> & { privateCA?: boolean; activating?: boolean } = {},
) {
  const defaults = baseUpdates(publicKey, { root, mode })
  const { current: base, source } = defaults
  const disabled = (startup?: string) => start({ updates: { mode, current: base, startup } })
  if (!source || mode === 'development') return start({ updates: defaults })

  let saved, active
  try {
    saved = installed(home)
    active = selectedRelease(saved, source.publicKey, base.version)
  } catch { return disabled('无法核实已安装的工作台，已使用内置版本并暂停更新。') }
  if (!saved) return start({ updates: defaults })

  const floor = active ? { id: active.id, version: active.manifest.version } : base
  const candidates: ReturnType<typeof verifyRelease>[] = []
  let failed = false
  if (saved.pending) {
    try {
      const pending = verifyRelease(saved.packages.get(saved.pending)!, source.publicKey)
      if (pending.id !== saved.pending || compareVersions(pending.manifest.version, floor.version) <= 0) {
        failed = true
      } else candidates.push(pending)
    } catch { failed = true }
  }
  if (active) candidates.push(active)

  // Only an uncommitted, strictly newer package can precede the active one.
  // Never try a historical slot. Preserve a newer incompatible selection as
  // the version floor even if only the built-in host can run right now.
  let unsupportedCA = false
  for (const release of [...candidates, undefined]) {
    signal?.throwIfAborted()
    if (release && release.manifest.runtime !== source.runtime) {
      failed = true
      continue
    }
    if (release && privateCA && !supportsRelayCA(release)) {
      unsupportedCA = true
      continue
    }
    const current = release ? { id: release.id, version: release.manifest.version } : base
    const retained = !release && active ? floor : undefined
    const startup = unsupportedCA ? '此工作台不支持中转私有 CA，暂时使用 ' + current.version + '。请更新工作台。'
      : failed ? '更新版本无法启动，已恢复到 ' + current.version + '。' : undefined
    let files: ReturnType<typeof extract> | undefined
    try {
      if (release) files = extract(home, root, release)
      const legacyUpdates = release && !release.files.has('dist/src/updates/desktop.js')
      const app = await start({ studio: files?.studio, legacyUpdates, updates: { mode, current, retained, source, startup } })
      // A tentative full installation must not prune the old desktop's
      // workbench before its own authenticated activation receipt.
      const selected = (retained ?? current).id
      try {
        if (!activating && (saved.cleanup || selected !== saved.current || saved.pending !== null)) {
          select(home, { current: selected, pending: null })
        }
      } catch {
        await app.close()
        files?.remove()
        return disabled('无法保存更新记录，已使用内置版本。')
      }
      if (files) void app.stopped.then(files.remove)
      return app
    } catch (error) {
      files?.remove()
      if (signal?.aborted || !release) throw error
      failed = true
    }
  }
  throw new Error('无法打开内置工作台')
}
