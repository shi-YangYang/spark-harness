import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { type FileHandle, open, unlink } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  type DesktopManifest, desktopManifestBytes, desktopReleaseId, type DesktopTarget, installerName, MAX_DESKTOP_BYTES,
  openInstaller, parseDesktopManifest, verifyDesktopInstaller,
} from '../shared/desktop-release.ts'
import { MAX_MANIFEST_BYTES } from '../shared/release.ts'
import { TeamError } from '../shared/team.ts'
import { verifyApk } from './apk.ts'
import { checkBody, limitBodyTime, TRANSFER_TIMEOUT } from './http.ts'

export type InstallerTarget = DesktopTarget | 'android'
export type Installer = Pick<DesktopManifest, 'version' | 'size' | 'sha256'> & { target: InstallerTarget }
export type InstallerFile<M extends Installer = Installer> = { id: string; file: string; manifest: M; versionCode?: number }
export type DesktopPackage = InstallerFile<DesktopManifest>
export type UploadSource = IncomingMessage | { file: FileHandle; size: number }
export type UploadBody = { stream: Readable; length?: number }
export type Retirement = string | { file: string; replacement: DesktopPackage }
export type StageInstaller = <M extends Installer>(
  receive: (file: FileHandle) => Promise<M>, identify: (manifest: M) => string,
) => Promise<InstallerFile<M>>
const filename = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.bin$/
const invalid = () => new TeamError(422, 'release_invalid', '安装包校验失败，请检查平台、格式和文件完整性')
const busy = () => new TeamError(429, 'transfer_limit', '同时传输的安装包过多，请稍后重试')
const missing = () => new TeamError(404, 'not_found', '更新包不存在或已撤回')

export function downloadName({ target, version }: Installer) {
  return target === 'android' ? 'Spark-Harness-' + version + '-android.apk' : installerName(version, target)
}

async function verifyInstaller(file: FileHandle, manifest: Installer) {
  const { target } = manifest
  if (target === 'android') return verifyApk(file, manifest)
  await verifyDesktopInstaller(file, { ...manifest, target })
}

export function readDesktopManifest(line: Buffer, target: DesktopTarget) {
  try {
    const manifest = parseDesktopManifest(JSON.parse(line.toString('utf8')), target)
    if (line.equals(desktopManifestBytes(manifest))) return manifest
  } catch { /* No parser input or file names in errors. */ }
  throw invalid()
}

// A single bounded header, followed by the raw installer. Never read ahead of the disk writer.
async function receive({ stream, length: declared }: UploadBody, file: FileHandle, target: DesktopTarget) {
  const line = Buffer.allocUnsafe(MAX_MANIFEST_BYTES)
  let length = 0
  let written = 0
  let manifest: DesktopManifest | undefined
  for await (const part of stream.iterator({ destroyOnReturn: false })) {
    let bytes: Buffer = part
    if (!manifest) {
      const end = bytes.indexOf(10)
      const count = end < 0 ? bytes.length : end
      if (length + count > line.length) throw invalid()
      bytes.copy(line, length, 0, count)
      length += count
      if (end < 0) continue
      manifest = readDesktopManifest(line.subarray(0, length), target)
      if (declared !== undefined && declared !== length + 1 + manifest.size) throw invalid()
      bytes = bytes.subarray(end + 1)
    }
    written += bytes.length
    if (written > manifest.size) throw invalid()
    if (bytes.length) await file.writeFile(bytes)
  }
  if (!manifest || written !== manifest.size) throw invalid()
  return manifest
}

// One byte range for a fresh installation only. Ignore unsupported syntax
// and weak or stale If-Range validators; null means a valid but empty range.
function byteRange(req: IncomingMessage, size: number, etag: string) {
  const { range, 'if-range': validator } = req.headers
  if (req.method !== 'GET' || !range || (validator !== undefined && validator !== etag)) return
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
  if (!match || (!match[1] && !match[2])) return
  if (!match[1]) {
    const length = Number(match[2])
    return length ? { start: Math.max(0, size - length), end: size - 1 } : null
  }
  const start = Number(match[1])
  const end = match[2] ? Number(match[2]) : Infinity
  if (end < start) return
  if (start >= size) return null
  return { start, end: Math.min(size - 1, end) }
}

function sendHeaders(res: ServerResponse, manifest: Installer, downloadId?: string) {
  const { size, target } = manifest
  let range
  if (downloadId) {
    const etag = '"' + downloadId + '"'
    res.setHeader('ETag', etag)
    res.setHeader('Accept-Ranges', 'bytes')
    range = byteRange(res.req, size, etag)
    if (range === null) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size, 'Content-Length': 0 }).end()
      return
    }
    if (range) res.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size)
  }
  const bytes = range ?? { start: 0, end: size - 1 }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': target === 'android' ? 'application/vnd.android.package-archive' : 'application/octet-stream',
    'Content-Length': bytes.end - bytes.start + 1,
    'Content-Disposition': 'attachment; filename="' + downloadName(manifest) + '"',
  })
  if (res.req.method !== 'HEAD') return bytes
  res.end()
}

// Files are immutable and addressed solely by random local names. A database commit
// makes the new file visible. Never overwrite or unlink the previous file before it.
export class DesktopFiles {
  readonly #memory: boolean
  #root?: string
  #writers = 0
  readonly #downloads = new Map<ServerResponse, InstallerFile>()
  readonly #checks = new Map<string, { stamp: string; result: ReturnType<typeof verifyInstaller> }>()

  constructor(database: string) {
    this.#memory = database === ':memory:'
    if (!this.#memory) this.#root = resolve(database) + '.desktop'
  }

  #path(name: string) {
    if (!filename.test(name)) throw invalid()
    if (!this.#root) this.#root = mkdtempSync(join(tmpdir(), 'spark-relay-desktop-'))
    const root = lstatSync(this.#root, { throwIfNoEntry: false })
    if (!root) mkdirSync(this.#root, { mode: 0o700 })
    else if (!root.isDirectory() || (process.platform !== 'win32' && (root.mode & 0o077))) {
      throw new TeamError(500, 'release_directory', '请检查安装包目录及其访问权限')
    }
    return join(this.#root, name)
  }

  // Drop only abandoned uploads, not a second process's in-flight transfer or an indexed file.
  clean(referenced: Set<string>) {
    try {
      if (!this.#root || !lstatSync(this.#root, { throwIfNoEntry: false })?.isDirectory()) return
      for (const name of readdirSync(this.#root)) {
        if (!filename.test(name) || referenced.has(name)) continue
        const stat = lstatSync(join(this.#root, name), { throwIfNoEntry: false })
        if (stat?.isFile() && stat.mtimeMs < Date.now() - 2 * TRANSFER_TIMEOUT) void this.remove(name)
      }
    } catch { console.warn('无法检查安装包目录，请核对中转的访问权限') }
  }

  close() {
    if (this.#memory && this.#root) rmSync(this.#root, { recursive: true, force: true })
  }

  async remove(retired: Retirement) {
    const name = typeof retired === 'string' ? retired : retired.file
    this.#checks.delete(name)
    for (const [response, active] of this.#downloads) {
      if (active.file !== name) continue
      if (typeof retired === 'string') response.destroy()
      // Same installer promoted to an update: active reads keep their open
      // handles. A later withdrawal must still cancel these responses.
      else this.#downloads.set(response, retired.replacement)
    }
    try { await unlink(this.#path(name)) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('未能清理停用的安装包，将在后续启动时重试')
    }
  }

  // Only this process can use the open descriptor. No private upload is ever
  // addressable as a release, even if the process exits before finishing.
  async temporaryUpload() {
    const path = this.#path(randomUUID() + '.bin')
    const file = await open(path, 'wx+', 0o600)
    try { await unlink(path) }
    catch (error) {
      await file.close()
      throw error
    }
    return file
  }

  admitWriter() {
    if (this.#writers >= 2) throw busy()
    this.#writers++
    return () => { this.#writers-- }
  }

  async upload(source: UploadSource, target: DesktopTarget, commit: (next: DesktopPackage) => Retirement[]) {
    const next = await this.stageUpload(source, MAX_DESKTOP_BYTES,
      (stage, body) => stage(file => receive(body, file, target), desktopReleaseId), commit)
    return next.id
  }

  // Single-channel and combined uploads share admission, disk verification and
  // cleanup. Only a successful synchronous DB commit transfers ownership.
  async stageUpload<T>(source: UploadSource, limit: number, read: (stage: StageInstaller, body: UploadBody) => Promise<T>,
    commit: (next: T) => Retirement[]) {
    const req = 'headers' in source ? source : undefined
    if (req) checkBody(req, 'application/octet-stream', limit)
    const release = this.admitWriter()
    let body: UploadBody | undefined
    const pending: string[] = []
    const stage: StageInstaller = async (receiveFile, identify) => {
      const name = randomUUID() + '.bin'
      const file = await open(this.#path(name), 'wx+', 0o600)
      pending.push(name)
      try {
        const manifest = await receiveFile(file)
        await file.sync()
        let versionCode
        try { versionCode = await verifyInstaller(file, manifest) }
        catch {
          if (manifest.target === 'android') {
            throw new TeamError(422, 'release_invalid', 'APK 校验失败，请核对应用、版本、versionCode 和文件完整性，勿上传调试包')
          }
          throw invalid()
        }
        return { file: name, id: identify(manifest), manifest, versionCode }
      } finally { await file.close() }
    }
    try {
      if ('headers' in source) {
        limitBodyTime(source, TRANSFER_TIMEOUT)
        const length = source.headers['content-length']
        body = { stream: source, length: length === undefined ? undefined : Number(length) }
      } else {
        body = { stream: source.file.createReadStream({ start: 0, autoClose: false }), length: source.size }
      }
      const next = await read(stage, body)
      if (req && (!req.complete || req.socket.destroyed)) throw invalid()
      const retired = commit(next)
      pending.length = 0
      await Promise.all(retired.map(old => this.remove(old)))
      return next
    } catch (error) {
      if (req && !req.complete && !req.destroyed) limitBodyTime(req)
      req?.resume()
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
        throw new TeamError(507, 'release_space', '中转存储空间不足，请清理后重试')
      }
      throw error
    } finally {
      await Promise.all(pending.map(name => this.remove(name)))
      if (!req) body?.stream.destroy()
      release()
    }
  }

  // On restart or a changed file, the first readers share one full hash operation.
  // Before every draft promotion read and verify again.
  async #checked({ file, manifest, id, versionCode }: InstallerFile, current: boolean) {
    const handle = await openInstaller(this.#path(file))
    try {
      if (!current) {
        await verifyInstaller(handle, manifest)
        return handle
      }
      const stat = await handle.stat({ bigint: true })
      const stamp = [id, stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':')
      let check = this.#checks.get(file)
      if (check?.stamp !== stamp) {
        check = { stamp, result: verifyInstaller(handle, manifest) }
        this.#checks.set(file, check)
      }
      if (await check.result !== versionCode) throw invalid()
      return handle
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  async verify(next: InstallerFile, current = false) {
    if (!current && this.#writers >= 2) throw busy()
    if (!current) this.#writers++
    try {
      const handle = await this.#checked(next, current)
      await handle.close()
    } finally {
      if (!current) this.#writers--
    }
  }

  async send(res: ServerResponse, next: InstallerFile, current: () => boolean, downloadId?: string) {
    if (this.#downloads.size >= 4) throw busy()
    const { manifest } = next
    this.#downloads.set(res, next)
    let handle: FileHandle | undefined
    try {
      try { handle = await this.#checked(next, true) }
      catch {
        // A promotion may have removed the old path while we were opening it.
        const replacement = this.#downloads.get(res)
        if (!replacement || replacement === next) throw missing()
        try { handle = await this.#checked(replacement, true) }
        catch { throw missing() }
      }
      if (!current()) throw missing()
      if (res.destroyed) return
      const bytes = sendHeaders(res, manifest, downloadId)
      if (!bytes) return
      const stream = handle.createReadStream(bytes)
      if (downloadId) {
        // Caddy can buffer several writes between drains. Keep the upstream
        // idle window longer than its 5-minute public download write timeout.
        res.setTimeout(10 * 60 * 1000, () => res.destroy())
        await pipeline(stream, res)
      } else await pipeline(stream, res, { signal: AbortSignal.timeout(TRANSFER_TIMEOUT) })
    } finally {
      this.#downloads.delete(res)
      await handle?.close()
    }
  }
}
