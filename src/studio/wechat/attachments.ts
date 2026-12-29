import { realpathSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { sensitive, version, visible } from '../public-files.ts'
import { SendCorrection, WechatDenied, type Operation } from './access.ts'
import { oneMessage, sendTargetCorrection } from './queries.ts'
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

  async function snapshot<T>(op: Operation, conversation: string, kind: MediaKind, input: string,
    action: (conversation: string, file: Snapshot) => Promise<T>) {
    const field = kind + '_path'
    const hint = field + ' 请使用当前工作区相对路径，用 / 分隔，不加 ./ 前缀。'
    if (!input.trim()) return new SendCorrection(hint)
    const prefixed = input.startsWith('./')
    const parts = (prefixed ? input.slice(2) : input).split('/')
    if (!input.isWellFormed() || !parts.every(name => visible(name) && !name.startsWith('-'))) {
      throw new WechatDenied('未发送。附件路径不符合安全要求，请勿重试。')
    }
    const correction = sendTargetCorrection(conversation)
    if (correction) return correction
    if (prefixed) return new SendCorrection(hint)
    const path = join(op.cwd, input)
    const extension = extname(path).slice(1).toLowerCase()
    if (!(kind === 'file' ? files : media[kind]).includes(extension)) {
      return new SendCorrection(field + ' 的文件类型不受此工具支持，请核对附件类型和路径，不要更改文件。')
    }
    guard(op, path)
    let data
    try { data = await read(path) }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return new SendCorrection('未找到附件，请核对 ' + field + ' 是否为当前工作区的相对路径。')
      }
      throw error
    }
    if (sensitive.test(data.bytes.toString('utf8'))) throw new WechatDenied('未发送。附件不符合安全要求，请勿重试。')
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
      return action(conversation, { mediaPath, fileName, check })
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
