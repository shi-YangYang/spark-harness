import { z } from 'zod'
import { sensitive } from '../public-files.ts'
import { WechatDenied } from './access.ts'
import { WechatWriteOutcome } from './commands.ts'
import { action, domain, flag, keys, one, option, text } from './domain-actions.ts'
import { saveDownload, withUploads } from './transfers.ts'

const style = z.enum(['classic', 'colorful']).default('classic')
const image = { path: text.optional(), filePath: text.optional(), mediaPath: text.optional(), ...keys }
const field = z.string().trim().refine(value => value.isWellFormed() && !/\p{Cc}/u.test(value) && !sensitive.test(value))
const label = field.min(1).refine(value => Buffer.byteLength(value) <= 64).optional()
const signature = field.refine(value => Array.from(value).reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 1 : 2), 0) <= 60)

function getImage(name: 'avatar' | 'cover') {
  return action('query', {}, (_, op, kit) =>
    saveDownload(kit, op, output => op.run(['me', name, 'get', '--output', output])))
}

function setImage(name: 'avatar' | 'cover') {
  return action('write', {
    ...image,
    offset: (name === 'cover' ? z.number().min(-1).max(1) : z.never()).optional(),
    clearOffset: name === 'cover' ? flag : z.never().optional(),
  }, (body, op, kit) => {
    const path = one('图片路径', body.path, body.filePath, body.mediaPath)
    if (body.clearOffset && body.offset !== undefined) throw new WechatDenied('offset 和 clearOffset 不能同时使用。')
    return withUploads(kit, op, [{ kind: 'image', path }], async ([file], guarded) => {
      const result = await guarded.run(['me', name, 'set', file.mediaPath, ...option('--offset', body.offset)])
      const available = name === 'avatar' ? result.avatarAvailable : (result.cover as { available?: boolean })?.available
      if (available !== true) throw new WechatWriteOutcome()
      return { [name === 'avatar' ? 'avatarAvailable' : 'coverAvailable']: available, syncedAt: result.syncedAt }
    })
  })
}

// This is a public contact QR image, never the account login code.
function qr(reset: boolean) {
  return action(reset ? 'write' : 'query', { style, ...(reset && keys) }, async (body, op, kit) => {
    let received = false
    try {
      const saved = await saveDownload(kit, op, async output => {
        const result = await op.run(['me', 'qr-code', ...(reset ? ['reset'] : []), '--style=' + body.style, '--output', output])
        received = true
        if (result.reset !== reset || result.style !== body.style) throw new Error()
        return result
      })
      return { ...saved, reset, style: body.style }
    } catch (error) {
      if (reset && received) throw new WechatWriteOutcome()
      throw error
    }
  })
}

export const me = domain({
  get: action('query', { refresh: flag }, async (body, op) => {
    const { nickname, alias, gender, region, signature, patSuffix, cover, avatarAvailable, syncedAt } =
      await op.run(['me', 'get', ...(body.refresh ? ['--refresh'] : [])])
    return { nickname, alias, gender, region, signature, patSuffix, cover, avatarAvailable, syncedAt }
  }),
  set: action('write', {
    nickname: label, gender: z.enum(['male', 'female']).optional(), signature: signature.optional(), clearSignature: flag,
    country: label, province: label, city: label, clearRegion: flag, ...keys,
  }, async (p, op) => {
    if (p.clearSignature && p.signature !== undefined || p.clearRegion && (p.country || p.province || p.city)) {
      throw new WechatDenied('不能同时填写和清除同一项资料。')
    }
    const args = ['me', 'set']
    for (const name of ['nickname', 'gender', 'signature', 'country', 'province', 'city'] as const) {
      if (p[name] !== undefined) args.push('--' + name + '=' + p[name])
    }
    if (p.clearSignature) args.push('--clear-signature')
    if (p.clearRegion) args.push('--clear-region')
    if (args.length === 2) throw new WechatDenied('请填写要修改的微信资料。')
    const { nickname, gender, signature, region, syncedAt } = await op.run(args)
    if (typeof nickname !== 'string') throw new WechatWriteOutcome()
    return { nickname, gender, signature, region, syncedAt }
  }),
  qr: qr(false),
  'qr-reset': qr(true),
  'avatar-get': getImage('avatar'),
  'avatar-set': setImage('avatar'),
  'cover-get': getImage('cover'),
  'cover-set': setImage('cover'),
})
