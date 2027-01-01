import { createHash, randomUUID } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { z } from 'zod'
import { MAX_BUNDLE_BYTES } from '../shared/release-bundle.ts'
import { TeamError } from '../shared/team.ts'
import { UPLOAD_PART_BYTES, type UploadStatus } from '../shared/upload.ts'
import type { DesktopFiles, UploadSource } from './desktop-files.ts'
import { limitBodyTime, readBody } from './http.ts'

export const uploadPlan = z.strictObject({
  path: z.string().min(1).max(160),
  size: z.int().positive().max(MAX_BUNDLE_BYTES),
  hashes: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(Math.ceil(MAX_BUNDLE_BYTES / UPLOAD_PART_BYTES)),
}).refine(plan => plan.hashes.length === Math.ceil(plan.size / UPLOAD_PART_BYTES))

type Result = { revision: string }
type Session = {
  id: string; binding: string; size: number; hashes: string[]; offset: number
  state: 'uploading' | 'writing' | 'processing'
  file?: FileHandle; timer: NodeJS.Timeout; cancelled?: boolean; pending?: Promise<Result>
}
type Receipt = { binding: string; result: Result; offset: number; timer: NodeJS.Timeout }

const missing = () => new TeamError(404, 'upload_expired', '上传已过期，请重新选择文件')
const mismatch = () => new TeamError(409, 'upload_conflict', '上传内容或位置不一致，请重新选择文件')

function binding(req: IncomingMessage, path: string) {
  return JSON.stringify([path, req.headers['if-match'], req.headers['x-spark-release-metadata']])
}

// One relay process serves one admin realm. Only authenticated requests reach
// this store. A reselected file needs no persistent browser ID or saved password.
export class Uploads {
  readonly #files: DesktopFiles
  readonly #sessions = new Map<string, Session>()
  readonly #receipts = new Map<string, Receipt>()

  constructor(files: DesktopFiles) {
    this.#files = files
  }

  #drop(session: Session) {
    clearTimeout(session.timer)
    this.#sessions.delete(session.id)
    void session.file?.close().catch(() => console.warn('无法关闭上传暂存文件'))
  }

  #forget(id: string) {
    clearTimeout(this.#receipts.get(id)?.timer)
    this.#receipts.delete(id)
  }

  close() {
    for (const session of this.#sessions.values()) this.#drop(session)
    for (const id of this.#receipts.keys()) this.#forget(id)
  }

  start(req: IncomingMessage, plan: z.infer<typeof uploadPlan>, maximum: number) {
    const { size, hashes, path } = plan
    if (size > maximum) throw new TeamError(413, 'too_large', '文件过大')
    const key = binding(req, path)
    let reserved = 0
    for (const session of this.#sessions.values()) {
      reserved += session.size
      if (!session.cancelled && session.binding === key && session.size === size &&
          hashes.every((hash, i) => session.hashes[i] === hash)) return this.status(session.id)
    }
    if (this.#sessions.size >= 4 || reserved + size > 2 * MAX_BUNDLE_BYTES) {
      throw new TeamError(429, 'transfer_limit', '等待续传的文件过多，请稍后重试')
    }
    const id = randomUUID()
    const timer = setTimeout(() => this.cancel(id), 2 * 60 * 60_000).unref()
    this.#sessions.set(id, { id, timer, binding: key, offset: 0, state: 'uploading', size, hashes })
    return this.status(id)
  }

  status(id: string): UploadStatus<Result> {
    const session = this.#sessions.get(id)
    if (session && !session.cancelled) return { id, state: session.state, offset: session.offset }
    const receipt = this.#receipts.get(id)
    if (!receipt) throw missing()
    return { id, state: 'done', offset: receipt.offset, result: receipt.result }
  }

  cancel(id: string) {
    const session = this.#sessions.get(id)
    if (!session || session.state === 'processing') return
    if (session.state === 'writing') session.cancelled = true
    else this.#drop(session)
  }

  async put(req: IncomingMessage, id: string, offset: number) {
    const session = this.#sessions.get(id)
    if (!session || session.cancelled) throw missing()
    if (session.state === 'writing') {
      req.resume()
      throw new TeamError(503, 'upload_pending', '上一分片正在保存，请稍后重试')
    }
    if (session.state !== 'uploading' || offset > session.offset || offset >= session.size ||
        offset % UPLOAD_PART_BYTES !== 0) throw mismatch()
    const release = this.#files.admitWriter()
    session.state = 'writing'
    session.timer.refresh()
    try {
      const size = Math.min(session.size - offset, UPLOAD_PART_BYTES)
      const idle = limitBodyTime(req, 90_000)
      const bytes = await readBody(req, 'application/octet-stream', size, idle)
      if (session.cancelled) throw missing()
      if (!req.complete || bytes.length !== size ||
          createHash('sha256').update(bytes).digest('hex') !== session.hashes[offset / UPLOAD_PART_BYTES]) {
        throw new TeamError(422, 'release_invalid', '分片校验失败，请重新选择文件')
      }
      // A late duplicate can confirm the current offset but never append twice.
      if (offset === session.offset) {
        try {
          session.file ??= await this.#files.temporaryUpload()
          await session.file.writeFile(bytes)
          session.offset += bytes.length
        } catch (error) {
          session.cancelled = true // A partial write cannot be resumed.
          if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
            throw new TeamError(507, 'release_space', '中转存储空间不足，请清理后重试')
          }
          throw error
        }
      }
    } finally {
      release()
      session.state = 'uploading'
      if (session.cancelled) this.#drop(session)
      else session.timer.refresh()
    }
    return this.status(id)
  }

  async publish(req: IncomingMessage, path: string, write: (source: UploadSource) => Promise<Result>) {
    const id = req.headers['x-spark-upload-id']
    if (id === undefined) return write(req) // Original single-request clients.
    if (typeof id !== 'string' || req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0)) {
      throw mismatch()
    }
    // A browser or proxy can replay a request on a reused connection before
    // the application sees the lost reply. Bind both paths to the exact write.
    const key = binding(req, path)
    const receipt = this.#receipts.get(id)
    if (receipt) {
      if (receipt.binding !== key) throw mismatch()
      return receipt.result
    }
    const session = this.#sessions.get(id)
    if (!session || session.cancelled) throw missing()
    if (session.binding !== key || session.offset !== session.size || !session.file) throw mismatch()
    if (session.pending) return session.pending
    if (session.state !== 'uploading') throw mismatch()
    session.state = 'processing'
    clearTimeout(session.timer)
    try {
      session.pending = write({ file: session.file, size: session.size })
      const result = await session.pending
      // The response may be lost after the transaction. Only this upload's
      // result is authoritative; never infer success from a matching version.
      if (this.#receipts.size >= 32) this.#forget(this.#receipts.keys().next().value!)
      const timer = setTimeout(() => this.#forget(id), 10 * 60_000).unref()
      this.#receipts.set(id, { binding: key, result, timer, offset: session.offset })
      return result
    } finally {
      this.#drop(session)
    }
  }
}
