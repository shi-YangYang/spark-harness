import { createWriteStream } from 'node:fs'
import { buffer } from 'node:stream/consumers'
import { pipeline } from 'node:stream/promises'
import {
  desktopReleaseId, type DesktopManifest, type DesktopTarget, verifyDesktopManifest,
} from '../shared/desktop-release.ts'
import { fetchRelay, type RelayAuthority } from '../shared/relay-http.ts'
import {
  compareVersions, MAX_MANIFEST_BYTES, releaseId, releaseSize, verifyReleaseManifest, type ReleaseManifest,
} from '../shared/release.ts'
import type { UpdateState } from '../shared/studio.ts'
import { relayApiRoot, TeamError } from '../shared/team.ts'

export const changed = () => new TeamError(409, 'update_changed', '版本已变化或撤回，请重新检查更新。')
export const invalid = () => new TeamError(422, 'update_invalid', '更新校验失败，请检查发行公钥与更新包。')
export const storage = () => new TeamError(500, 'update_storage', '无法保存更新，请检查磁盘空间和目录权限。')

export function updateChannel(relay: string, authority?: RelayAuthority) {
  const root = relayApiRoot(relay) + '/updates/'
  return (path: string, signal: AbortSignal) =>
    fetchRelay(root + path, { cache: 'no-store', signal, headers: { 'Accept-Encoding': 'identity' } }, authority)
}
export type UpdateChannel = ReturnType<typeof updateChannel>

/** No credentials or redirects. Bound both the declared length and the stream
 * (also for legacy workbench packages without a Content-Length). */
async function* receive(read: UpdateChannel, path: string, limit: number, signal: AbortSignal,
  kind: 'manifest' | 'package' | 'installer') {
  try {
    const response = await read(path, signal)
    const length = response.headers.get('content-length')
    const encoding = response.headers.get('content-encoding')
    if (response.status === 204 && kind === 'manifest') return
    if (response.status !== 200 || !response.body || Number(length) > limit ||
      (kind === 'installer' && (length !== String(limit) || (encoding && encoding !== 'identity')))) {
      void response.body?.cancel()
      if (response.status === 404 || response.status === 204) throw changed()
      throw invalid()
    }
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > limit) throw invalid()
      yield chunk
    }
    if (!size || (kind !== 'manifest' && size !== limit)) throw invalid()
  } catch (error) {
    if (error instanceof TeamError) throw error
    throw new TeamError(503, 'update_unavailable', signal.aborted ? '连接更新服务超时，请重试。' : '无法连接更新服务，请检查中转地址与网络。')
  }
}

export async function workbenchPackage(read: UpdateChannel, id: string, size: number, stop: AbortSignal) {
  const signal = AbortSignal.any([AbortSignal.timeout(30_000), stop])
  return buffer(receive(read, 'packages/' + id, size, signal, 'package'))
}

async function latest(read: UpdateChannel, path: string, stop: AbortSignal): Promise<unknown> {
  const signal = AbortSignal.any([AbortSignal.timeout(8000), stop])
  const bytes = await buffer(receive(read, path + 'latest', MAX_MANIFEST_BYTES, signal, 'manifest'))
  if (!bytes.length) return
  try { return JSON.parse(bytes.toString()) }
  catch { throw invalid() }
}

export async function workbenchManifest(read: UpdateChannel, key: string, signal: AbortSignal) {
  const raw = await latest(read, '', signal)
  if (raw === undefined) return
  try { return verifyReleaseManifest(raw, key) }
  catch { throw invalid() }
}

export async function desktopManifest(read: UpdateChannel, key: string, target: DesktopTarget, signal: AbortSignal) {
  let raw
  try { raw = await latest(read, 'desktop/' + target + '/', signal) }
  catch (error) {
    // Older relays have no desktop channel. An absent release still fails any pinned confirmation.
    if (error instanceof TeamError && error.code === 'update_changed') return
    throw error
  }
  if (raw === undefined) return
  try { return verifyDesktopManifest(raw, key, target) }
  catch { throw invalid() }
}

export async function downloadInstaller(read: UpdateChannel, manifest: DesktopManifest, path: string,
  stop: AbortSignal, progress: (bytes: number) => void) {
  const route = 'desktop/' + manifest.target + '/packages/' + desktopReleaseId(manifest)
  const signal = AbortSignal.any([AbortSignal.timeout(15 * 60_000), stop])
  async function* body() {
    let count = 0
    let next = 0
    for await (const chunk of receive(read, route, manifest.size, signal, 'installer')) {
      count += chunk.length
      yield chunk
      if (Date.now() >= next || count === manifest.size) {
        progress(count)
        next = Date.now() + 250
      }
    }
  }
  try { await pipeline(body(), createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal }) }
  catch (error) {
    if (signal.aborted && !stop.aborted) throw new TeamError(503, 'update_timeout', '下载安装包超时，请重试。')
    throw error
  }
}

export type Channels = { workbench?: ReleaseManifest; desktop?: DesktopManifest; error?: unknown }

// Both formats must advance past the installed desktop and activated
// workbench. For equal NEW candidates prefer the complete installation.
export function chooseUpdate(channels: Channels, current: string, runtime: string,
  installed: string): UpdateState['available'] {
  const { workbench, desktop, error } = channels
  const higher = (version: string) => compareVersions(version, installed) > 0 && compareVersions(version, current) > 0
  const small = workbench && higher(workbench.version) ? workbench : undefined
  if (desktop && higher(desktop.version) &&
    (!small || small.runtime !== runtime || compareVersions(desktop.version, small.version) >= 0)) {
    const { version, notes, size } = desktop
    return { id: desktopReleaseId(desktop), kind: 'desktop', version, notes, size }
  }
  if (small?.runtime === runtime) {
    return { id: releaseId(small), version: small.version, notes: small.notes, size: releaseSize(small) }
  }
  if (error) throw error
  if (small) throw new TeamError(409, 'update_runtime', '此版本需要新的运行环境，请更新完整应用。')
}
