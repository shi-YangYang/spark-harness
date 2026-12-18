import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from '../shared/database.ts'
import { desktopReleaseId, type DesktopManifest, type DesktopTarget, installerName } from '../shared/desktop-release.ts'
import { compareVersions, manifestBytes } from '../shared/release.ts'
import {
  bundleManifestBytes, MAX_BUNDLE_BYTES, MAX_BUNDLE_MANIFEST_BYTES, verifyBundleManifest,
} from '../shared/release-bundle.ts'
import { TeamError } from '../shared/team.ts'
import type { StageInstaller } from './desktop-files.ts'
import type { createDesktopReleases } from './desktop-releases.ts'
import { type Releases, requireNewer } from './releases.ts'

export type BundleState = {
  revision: string; configured: boolean; maxBytes: number; maxManifestBytes: number; floor: string | null
  workbench: { version: string; notes: string } | null
  installers: { target: DesktopTarget; version: string; notes: string; size: number; name: string; url: string }[]
}

const invalid = () => new TeamError(422, 'release_invalid', '合并更新包校验失败，请检查文件完整性、版本和发行公钥')

function header(line: Buffer, key: string) {
  try {
    const manifest = verifyBundleManifest(JSON.parse(line.toString('utf8')), key)
    if (line.equals(bundleManifestBytes(manifest))) return manifest
  } catch { /* Do not expose parser input or key material. */ }
  throw invalid()
}

// Read no further than the current payload. The largest buffered member is
// the bounded format 1 package already required by the workbench channel.
async function receive(req: IncomingMessage, key: string, floor: string | null, workbench: Releases, stage: StageInstaller) {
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
  })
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
    const { workbench: small, macos, windows } = header(line.subarray(0, length), key)
    const declared = req.headers['content-length']
    if (declared && Number(declared) !== length + 1 + small.size + macos.size + windows.size) throw invalid()
    requireNewer(small.version, floor)
    const manifest = manifestBytes(small)
    const bytes = Buffer.allocUnsafe(manifest.length + 1 + small.size)
    let offset = manifest.copy(bytes)
    bytes[offset++] = 10
    await take(small.size, part => { offset += part.copy(bytes, offset) })
    const prepared = workbench.prepareBundle(bytes)
    const mac = await desktop(macos)
    const win = await desktop(windows)
    if (chunk.length || !(await chunks.next()).done) throw invalid()
    return { workbench: prepared, mac, win }
  } finally { await chunks.return?.() }
}

export function createReleaseBundle(db: DatabaseSync, workbench: Releases, desktop: ReturnType<typeof createDesktopReleases>,
  key?: string) {
  const mac = desktop.channels.get('darwin-arm64')!
  const win = desktop.channels.get('win32-x64')!

  function snapshot() {
    const channels = [workbench.control(), mac.control(), win.control()]
    const revision = createHash('sha256').update(JSON.stringify(channels)).digest('hex')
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

  async function status(): Promise<BundleState> {
    const state = snapshot()
    const live = await Promise.all([mac.latest(), win.latest()])
    match('"' + state.revision + '"')
    const current = workbench.active?.manifest
    const installers: BundleState['installers'] = []
    for (const item of live) {
      if (!item) continue
      const { target, version, notes, size } = item
      installers.push({
        target, version, notes, size, name: installerName(version, target),
        url: '/v1/updates/desktop/' + target + '/packages/' + desktopReleaseId(item),
      })
    }
    return {
      ...state, configured: !!key, maxBytes: MAX_BUNDLE_BYTES, maxManifestBytes: MAX_BUNDLE_MANIFEST_BYTES,
      workbench: current ? { version: current.version, notes: current.notes } : null, installers,
    }
  }

  async function publish(req: IncomingMessage, expected?: string) {
    const { floor } = match(expected)
    if (!key) throw new TeamError(409, 'release_disabled', '请先在中转配置发行公钥')
    await desktop.files.stageUpload(req, MAX_BUNDLE_BYTES, stage => receive(req, key, floor, workbench, stage), next => {
      const retired = transaction(db, () => {
        match(expected)
        next.workbench.write()
        return [...mac.publishStaged(next.mac), ...win.publishStaged(next.win)]
      })
      next.workbench.activate()
      return retired
    })
  }
  return { status, publish }
}
