import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../shared/database.ts'
import { desktopReleaseId, type DesktopManifest, MAX_INSTALLER_BYTES } from '../shared/desktop-release.ts'
import { compareVersions } from '../shared/release.ts'
import {
  bundleManifestBytes, MAX_BUNDLE_BYTES, MAX_BUNDLE_MANIFEST_BYTES, parseBundleManifest,
} from '../shared/release-bundle.ts'
import { TeamError } from '../shared/team.ts'
import type { StageInstaller } from './desktop-files.ts'
import type { createDesktopReleases } from './desktop-releases.ts'
import type { ListedInstaller } from './installers.ts'
import { requireNewer } from './releases.ts'

export type BundleState = {
  revision: string; configured: boolean; maxBytes: number; maxInstallerBytes: number; maxManifestBytes: number; floor: string | null
  installers: ListedInstaller[]
}

const invalid = () => new TeamError(422, 'release_invalid', '合并更新包校验失败，请检查文件完整性、平台和版本')

function header(line: Buffer) {
  try {
    const manifest = parseBundleManifest(JSON.parse(line.toString('utf8')))
    if (line.equals(bundleManifestBytes(manifest))) return manifest
  } catch { /* Do not expose parser input. */ }
  throw invalid()
}

// Buffer only the bounded header. Stream each complete installer directly to staging.
async function receive(req: IncomingMessage, floor: string | null, stage: StageInstaller) {
  const chunks = req.iterator({ destroyOnReturn: false })
  let chunk: Buffer = Buffer.alloc(0)
  async function refill() {
    if (chunk.length) return
    const part = await chunks.next()
    if (part.done) throw invalid()
    chunk = part.value
  }
  async function take(length: number, consume: (part: Buffer) => void | Promise<void>) {
    while (length > 0) {
      await refill()
      const part = chunk.subarray(0, length)
      await consume(part)
      chunk = chunk.subarray(part.length)
      length -= part.length
    }
  }
  const desktop = (manifest: DesktopManifest) => stage(async file => {
    await take(manifest.size, part => file.writeFile(part))
    return manifest
  }, desktopReleaseId)
  try {
    const line = Buffer.allocUnsafe(MAX_BUNDLE_MANIFEST_BYTES)
    let length = 0
    while (true) {
      await refill()
      const end = chunk.indexOf(10)
      const count = end < 0 ? chunk.length : end
      if (length + count > line.length) throw invalid()
      chunk.copy(line, length, 0, count)
      length += count
      chunk = chunk.subarray(end < 0 ? count : count + 1)
      if (end >= 0) break
    }
    const { macos, windows } = header(line.subarray(0, length))
    const declared = req.headers['content-length']
    if (declared && Number(declared) !== length + 1 + macos.size + windows.size) throw invalid()
    requireNewer(macos.version, floor)
    const mac = await desktop(macos)
    const win = await desktop(windows)
    if (chunk.length || !(await chunks.next()).done) throw invalid()
    return { mac, win }
  } finally { await chunks.return?.() }
}

export function createReleaseBundle(db: DatabaseSync, desktop: ReturnType<typeof createDesktopReleases>) {
  const mac = desktop.channels.get('darwin-arm64')!
  const win = desktop.channels.get('win32-x64')!

  function snapshot() {
    const channels = [mac.control(), win.control()]
    const revision = createHash('sha256').update(JSON.stringify([channels, desktop.installers.snapshot()])).digest('hex')
    const floor = channels.map(channel => channel.floor).filter((v): v is string => !!v).sort(compareVersions).at(-1) ?? null
    return { revision, floor }
  }
  function match(expected?: string) {
    const state = snapshot()
    if (expected !== '"' + state.revision + '"') {
      throw new TeamError(412, 'release_changed', '版本列表已变化，请刷新后重试')
    }
    return state
  }

  async function downloads() {
    const live = await desktop.installers.list([mac, win])
    return { installers: live.map(item => item.download) }
  }

  async function status(): Promise<BundleState> {
    const state = snapshot()
    const live = await desktop.installers.list([mac, win])
    match('"' + state.revision + '"')
    return {
      ...state, configured: true, maxBytes: MAX_BUNDLE_BYTES, maxManifestBytes: MAX_BUNDLE_MANIFEST_BYTES,
      maxInstallerBytes: MAX_INSTALLER_BYTES, installers: live.map(item => item.admin),
    }
  }

  async function publish(req: IncomingMessage, expected?: string) {
    const { floor } = match(expected)
    await desktop.files.stageUpload(req, MAX_BUNDLE_BYTES, stage => receive(req, floor, stage), next =>
      transaction(db, () => {
        match(expected)
        return [...mac.publishStaged(next.mac), ...win.publishStaged(next.win)]
      }))
  }
  return { status, publish, downloads, match }
}
