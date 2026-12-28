import { realpathSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { sensitive, version, visible } from '../public-files.ts'
import type { Operation } from './access.ts'
import { oneMessage } from './queries.ts'
import { inspect, read, type WechatStorage } from './storage.ts'

const media = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp'],
  voice: ['silk', 'amr', 'mp3', 'wav', 'm4a', 'ogg'],
  video: ['mp4'],
}
const files = ['txt', 'md', 'csv', 'pdf', 'docx', 'xlsx', 'pptx', ...Object.values(media).flat()]
export type MediaKind = keyof typeof media | 'file'
export type Snapshot = { mediaPath: string; fileName: string; check(): void }

async function temporary<T>(op: Operation, action: (dir: string) => Promise<T>) {
  op.check()
  const base = realpathSync.native(op.session.directory)
  const dir = await mkdtemp(join(base, 'transfer-'))
  try { op.check(); return await action(dir) }
  finally { await rm(dir, { recursive: true, force: true }) }
}

function downloadExtension(contentType: unknown) {
  switch (contentType) {
    case 'image/png': return 'png'
    case 'image/jpeg': return 'jpg'
    case 'image/gif': return 'gif'
    case 'image/webp': return 'webp'
    case 'video/mp4': return 'mp4'
    case 'audio/mpeg': return 'mp3'
    case 'audio/ogg': return 'ogg'
    case 'audio/amr': return 'amr'
    case 'audio/silk': return 'silk'
    case 'audio/wav': return 'wav'
    case 'application/pdf': return 'pdf'
    case 'text/plain': return 'txt'
    default: return 'bin'
  }
}

export function attachments(storage: WechatStorage) {
  const { guard } = storage

  async function snapshot<T>(op: Operation, kind: MediaKind, input: string, action: (file: Snapshot) => Promise<T>) {
    if (!input.isWellFormed() || !input.split('/').every(name => visible(name) && !name.startsWith('-'))) throw new Error()
    const path = join(op.cwd, input)
    const extension = extname(path).slice(1).toLowerCase()
    if (!(kind === 'file' ? files : media[kind]).includes(extension)) throw new Error()
    guard(op, path)
    const data = await read(path)
    if (sensitive.test(data.bytes.toString('utf8'))) throw new Error()
    return temporary(op, async dir => {
      const fileName = basename(path)
      const mediaPath = join(dir, fileName)
      await writeFile(mediaPath, data.bytes, { flag: 'wx', mode: 0o400, signal: op.signal })
      const stamp = version(inspect(mediaPath))
      const check = () => {
        guard(op, path)
        data.check()
        if (version(inspect(mediaPath)) !== stamp) throw new Error()
      }
      check()
      return action({ mediaPath, fileName, check })
    })
  }

  async function download(op: Operation, conversation: string, messageId: string) {
    const message = await oneMessage(op, conversation, messageId)
    if (!['image', 'file', 'voice', 'video', 'sticker'].includes(message.kind)) throw new Error()
    const data = await temporary(op, async dir => {
      const target = join(dir, 'attachment')
      const result = await op.run(['messages', 'media', conversation, messageId, '--output', target, '--wait', '20'])
      if (result.state !== 'available' || result.output !== target) throw new Error()
      const { bytes } = await read(target)
      if (result.byteLength !== undefined && result.byteLength !== bytes.length) throw new Error()
      return { bytes, extension: downloadExtension(result.contentType) }
    })
    const saved = await storage.save(op, 'attachments', data.bytes, data.extension)
    return { ...saved, bytes: data.bytes.length }
  }

  return { snapshot, download }
}
