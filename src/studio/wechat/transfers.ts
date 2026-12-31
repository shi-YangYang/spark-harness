import { lstatSync, realpathSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { Operation } from './access.ts'
import { downloadExtension, downloadWithoutFile, temporary, type MediaKind, type Snapshot } from './attachments.ts'
import { downloadSummary } from './commands.ts'
import { safeResult, type WechatKit } from './kit.ts'
import { bundleBytes, inspect, read } from './storage.ts'

export function withUploads(kit: WechatKit, op: Operation, inputs: readonly { kind: MediaKind; path: string }[],
  next: (files: Snapshot[], op: Operation) => Promise<unknown>): Promise<unknown> {
  const files: Snapshot[] = []
  const verify = () => files.forEach(file => file.check())
  // Keep every snapshot open only through this invocation. Recheck all inputs
  // after the native identity poll, not just when we start preparing a batch.
  async function stage(index: number): Promise<unknown> {
    if (index === inputs.length) {
      verify()
      return next(files, {
        ...op, check() { op.check(); verify() },
        run: (args, before) => op.run(args, () => { verify(); before?.() }),
      })
    }
    const { kind, path } = inputs[index]
    return kit.files.upload(op, kind, path, file => {
      files.push(file)
      return stage(index + 1)
    })
  }
  return stage(0)
}

const targetExtensions = ['png', 'jpg', 'gif', 'webp', 'wxgf'] as const
export type StickerExtension = typeof targetExtensions[number]
type Download = {
  extension?: string; directory?: boolean; optional?: boolean; targetExtension?: StickerExtension
}
type Reply = Record<string, unknown>
const extensions = new Set([
  ...targetExtensions, 'jpeg', 'bmp', 'mp4', 'mov', '3gp', 'mp3', 'm4a', 'ogg', 'wav', 'amr', 'silk',
  'pdf', 'txt', 'md', 'json', 'csv', 'docx', 'xlsx', 'pptx', 'zip', 'wxapkg', 'bin',
])

// A zip request can legitimately return a single, uncompressed media file.
// Do not use a remote filename or an executable suffix as a local path.
function extension(bytes: Buffer, result: Reply, fallback?: string) {
  const header = bytes.toString('latin1', 0, 12)
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'png'
  if (header.startsWith('\xff\xd8\xff')) return 'jpg'
  if (header.startsWith('GIF8')) return 'gif'
  if (header.startsWith('RIFF') && header.endsWith('WEBP')) return 'webp'
  if (header.slice(4, 8) === 'ftyp') return 'mp4'
  if (header.startsWith('%PDF-')) return 'pdf'
  const [entry] = (result.moments as { items?: Reply[] }[] | undefined)?.[0]?.items ?? []
  const ext = downloadExtension(result.contentType ?? result.mediaType ?? entry?.mediaType)
  if (ext !== 'bin') return ext
  const suggested = extname(String(result.suggestedFilename ?? '')).slice(1).toLowerCase()
  if (extensions.has(suggested)) return suggested
  if (header.startsWith('PK\x03\x04')) return 'zip'
  if (result.packaging === 'single_file' && fallback === 'zip') return 'bin'
  return fallback && extensions.has(fallback) ? fallback : 'bin'
}

type DownloadFile = { path: string; name: string }

async function directoryFiles(path: string, files: DownloadFile[], prefix = ''): Promise<number> {
  if (!lstatSync(path).isDirectory() || realpathSync.native(path) !== path) throw new Error()
  let total = 0
  const entries = await readdir(path, { withFileTypes: true })
  for (const entry of entries) {
    // This label comes from the verified tree, never a manifest or an output
    // path. Keep subdirectories for disambiguation, including on Windows.
    const segment = entry.name
    const name = prefix + segment
    if (!segment.trim() || segment === '.' || segment === '..' || /[\\/:]|\p{Cc}/u.test(segment) ||
        safeResult(name) !== name) throw new Error()
    const child = join(path, entry.name)
    if (entry.isDirectory()) total += await directoryFiles(child, files, name + '/')
    else {
      total += Number(inspect(child).size)
      files.push({ path: child, name })
    }
    if (total > bundleBytes) throw new Error()
  }
  return total
}

// Message bundles can be ready to stream with missing or lower-quality items.
// Keep counts before the potentially long file list so truncation cannot hide them.
function downloadReceipt(state: string, result: Reply) {
  const summary = downloadSummary.optional().parse(result.summary)
  const missing = (summary?.skippedItems ?? 0) + (summary?.failedItems ?? 0)
  return {
    ...(state === 'partial' || missing > 0 ? { status: 'partial' } : {}),
    ...(summary && { summary }),
    ...(summary?.fallbackItems && { message: summary.fallbackItems + ' 项未取得首选清晰度，已保存较低清晰度的版本。' }),
  }
}

export function saveDownload(kit: WechatKit, op: Operation, execute: (target: string) => Promise<Reply>,
  options: Download = {}): Promise<Reply> {
  return temporary(op, async dir => {
    // wx checks the requested sticker filename against its actual media type.
    const suffix = options.targetExtension
    if (suffix !== undefined && !targetExtensions.includes(suffix)) throw new Error()
    const target = join(dir, suffix ? 'download.' + suffix : 'download')
    const result = await execute(target)
    op.check()
    if (downloadWithoutFile(result, target)) return result
    const state = String(result.state ?? result.status ?? '').toLowerCase()
    if (result.error || result.errorCode || result.ok === false || result.success === false ||
        ['failed', 'error', 'cancelled', 'canceled', 'refused', 'unavailable', 'expired'].includes(state)) throw new Error()
    const destination = result.output ?? (result.unpacked as Reply | undefined)?.directory
    if (destination !== undefined && destination !== target) throw new Error()
    const pending = ['pending', 'preparing', 'queued', 'running', 'waiting', 'planned', 'dry_run'].includes(state)
    if (!lstatSync(target, { throwIfNoEntry: false })) {
      // A pending job or a dry run can legitimately lack bytes. A completed
      // operation cannot: never turn a missing output into an apparent save.
      if (options.optional && !destination && (pending || result.dryRun === true || result.dry_run === true)) {
        return safeResult(result) as Reply
      }
      throw new Error()
    }
    if (pending || result.clientWaitExpired || state === 'unknown' || state === 'needs_review') throw new Error()
    const receipt = downloadReceipt(state, result)
    const save = async (path: string, reply: Reply, fallback?: string) => {
      op.check()
      const { bytes } = await read(path, !options.directory && (fallback === 'zip' || reply.packaging === 'zip') ? bundleBytes : undefined)
      const size = reply.byteLength ?? reply.contentBytes
      if (size != null && size !== bytes.length) throw new Error()
      const ext = extension(bytes, reply, fallback)
      const saved = await kit.storage.save(op, 'attachments', bytes, ext)
      return { ...saved, bytes: bytes.length }
    }
    if (!options.directory) return { ...receipt, ...await save(target, result, options.extension ?? suffix) }
    // Validate the complete tree before publishing the first requested file.
    const paths: DownloadFile[] = []
    await directoryFiles(target, paths)
    if (!paths.length) throw new Error()
    const files = []
    let bytes = 0
    for (const { path, name } of paths) {
      const file = await save(path, {}, extname(path).slice(1).toLowerCase())
      files.push({ name, ...file })
      bytes += file.bytes
    }
    return { ...receipt, bytes, files }
  })
}
