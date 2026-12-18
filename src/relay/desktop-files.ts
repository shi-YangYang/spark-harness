import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { type FileHandle, open, unlink } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  type DesktopManifest, desktopManifestBytes, desktopReleaseId, type DesktopTarget, installerName, MAX_DESKTOP_BYTES,
  openInstaller, verifyDesktopInstaller, verifyDesktopManifest,
} from '../shared/desktop-release.ts'
import { MAX_MANIFEST_BYTES } from '../shared/release.ts'
import { TeamError } from '../shared/team.ts'
import { checkBody, limitBodyTime, TRANSFER_TIMEOUT } from './http.ts'

export type DesktopPackage = { id: string; file: string; manifest: DesktopManifest }
export type StageInstaller = (receive: (file: FileHandle) => Promise<DesktopManifest>) => Promise<DesktopPackage>
const filename = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.bin$/
const invalid = () => new TeamError(422, 'release_invalid', '整应用更新包校验失败，请检查平台、文件、签名和发行公钥')
const busy = () => new TeamError(429, 'transfer_limit', '同时传输的安装包过多，请稍后重试')
const missing = () => new TeamError(404, 'not_found', '更新包不存在或已撤回')

export function signedManifest(line: Buffer, key: string, target: DesktopTarget) {
  try {
    const manifest = verifyDesktopManifest(JSON.parse(line.toString('utf8')), key, target)
    if (line.equals(desktopManifestBytes(manifest))) return manifest
  } catch { /* No parser input or file names in errors. */ }
  throw invalid()
}

// A single bounded header, followed by the raw installer. Never read ahead of the disk writer.
async function receive(req: IncomingMessage, file: FileHandle, key: string, target: DesktopTarget) {
  const line = Buffer.allocUnsafe(MAX_MANIFEST_BYTES)
  let length = 0
  let written = 0
  let manifest: DesktopManifest | undefined
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    let bytes: Buffer = part
    if (!manifest) {
      const end = bytes.indexOf(10)
      const count = end < 0 ? bytes.length : end
      if (length + count > line.length) throw invalid()
      bytes.copy(line, length, 0, count)
      length += count
      if (end < 0) continue
      manifest = signedManifest(line.subarray(0, length), key, target)
      const declared = req.headers['content-length']
      if (declared && Number(declared) !== length + 1 + manifest.size) throw invalid()
      bytes = bytes.subarray(end + 1)
    }
    written += bytes.length
    if (written > manifest.size) throw invalid()
    if (bytes.length) await file.writeFile(bytes)
  }
  if (!req.complete || !manifest || written !== manifest.size) throw invalid()
  return manifest
}

// Files are immutable and addressed solely by random local names. A database commit
// makes the new file visible. Never overwrite or unlink the previous file before it.
export class DesktopFiles {
  readonly #memory: boolean
  #root?: string
  #writers = 0
  readonly #downloads = new Map<ServerResponse, string>()
  readonly #checks = new Map<string, { stamp: string; result: Promise<void> }>()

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

  async remove(name: string) {
    this.#checks.delete(name)
    for (const [response, file] of this.#downloads) {
      if (file === name) response.destroy()
    }
    try { await unlink(this.#path(name)) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('未能清理停用的安装包，将在后续启动时重试')
    }
  }

  async upload(req: IncomingMessage, key: string, target: DesktopTarget, commit: (next: DesktopPackage) => string[]) {
    const next = await this.stageUpload(req, MAX_DESKTOP_BYTES, stage => stage(file => receive(req, file, key, target)), commit)
    return next.id
  }

  // Single-channel and combined uploads share admission, disk verification and
  // cleanup. Only a successful synchronous DB commit transfers ownership.
  async stageUpload<T>(req: IncomingMessage, limit: number, read: (stage: StageInstaller) => Promise<T>,
    commit: (next: T) => string[]) {
    checkBody(req, 'application/octet-stream', limit)
    if (this.#writers >= 2) throw busy()
    limitBodyTime(req, TRANSFER_TIMEOUT)
    this.#writers++
    const pending: string[] = []
    const stage: StageInstaller = async receiveFile => {
      const name = randomUUID() + '.bin'
      const file = await open(this.#path(name), 'wx+', 0o600)
      pending.push(name)
      try {
        const manifest = await receiveFile(file)
        await file.sync()
        try { await verifyDesktopInstaller(file, manifest) }
        catch { throw invalid() }
        return { file: name, id: desktopReleaseId(manifest), manifest }
      } finally { await file.close() }
    }
    try {
      const next = await read(stage)
      if (!req.complete || req.socket.destroyed) throw invalid()
      const retired = commit(next)
      pending.length = 0
      await Promise.all(retired.map(old => this.remove(old)))
      return next
    } catch (error) {
      if (!req.complete && !req.destroyed) limitBodyTime(req)
      req.resume()
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
        throw new TeamError(507, 'release_space', '中转存储空间不足，请清理后重试')
      }
      throw error
    } finally {
      await Promise.all(pending.map(name => this.remove(name)))
      this.#writers--
    }
  }

  // On restart or a changed file, the first readers share one full hash operation.
  // Before every draft promotion read and verify again, including after a key rotation.
  async #checked({ file, manifest, id }: DesktopPackage, current: boolean) {
    const handle = await openInstaller(this.#path(file))
    try {
      if (!current) {
        await verifyDesktopInstaller(handle, manifest)
        return handle
      }
      const stat = await handle.stat({ bigint: true })
      const stamp = [id, stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':')
      let check = this.#checks.get(file)
      if (check?.stamp !== stamp) {
        check = { stamp, result: verifyDesktopInstaller(handle, manifest) }
        this.#checks.set(file, check)
      }
      await check.result
      return handle
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  async verify(next: DesktopPackage, current = false) {
    if (!current && this.#writers >= 2) throw busy()
    if (!current) this.#writers++
    try {
      const handle = await this.#checked(next, current)
      await handle.close()
    } finally {
      if (!current) this.#writers--
    }
  }

  async send(res: ServerResponse, next: DesktopPackage, current: () => boolean) {
    if (this.#downloads.size >= 4) throw busy()
    const { file, manifest } = next
    this.#downloads.set(res, file)
    let handle: FileHandle | undefined
    try {
      try { handle = await this.#checked(next, true) }
      catch { throw missing() }
      if (!current()) throw missing()
      if (res.destroyed) return
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream', 'Content-Length': manifest.size,
        'Content-Disposition': 'attachment; filename="' + installerName(manifest.version, manifest.target) + '"',
      })
      const stream = handle.createReadStream({ start: 0, end: manifest.size - 1 })
      await pipeline(stream, res, { signal: AbortSignal.timeout(TRANSFER_TIMEOUT) })
    } finally {
      this.#downloads.delete(res)
      await handle?.close()
    }
  }
}
