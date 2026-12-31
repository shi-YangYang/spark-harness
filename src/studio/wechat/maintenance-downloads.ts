import { z } from 'zod'
import { WechatDenied, type Operation } from './access.ts'
import { noFileReceipt } from './commands.ts'
import { action, domain, flag, id, keys, one, option } from './domain-actions.ts'
import type { WechatKit } from './kit.ts'
import { saveDownload } from './transfers.ts'

const identifier = id.max(200)
const ids = z.union([identifier.transform(value => [value]), z.array(identifier).min(1).max(100)]).optional()
const source = {
  messageIds: ids, ids, fromChat: identifier.optional(), from: identifier.optional(), standard: flag, cachedOnly: flag,
}
const bundle = { id: identifier.optional(), bundleId: identifier.optional(), downloadId: identifier.optional() }
const format = z.enum(['zip', 'dir']).default('zip')

function downloadArgs(p: z.output<z.ZodObject<typeof source>>) {
  const messages = new Set(one('消息 ID 列表', p.messageIds, p.ids))
  const from = p.fromChat === undefined ? p.from : one('来源会话 ID', p.fromChat, p.from)
  return ['messages', 'download', ...messages, ...option('--from', from),
    ...(p.standard ? ['--standard'] : []), ...(p.cachedOnly ? ['--cached-only'] : [])]
}

function bundleId(p: z.output<z.ZodObject<typeof bundle>>) {
  return one('下载包 ID', p.id, p.bundleId, p.downloadId)
}

function bundleStatus(result: Record<string, unknown>) {
  const parsed = identifier.safeParse(result.id ?? result.bundleId)
  if (!parsed.success) throw new Error()
  return { ...result, bundle_id: parsed.data }
}

// A synchronous download can time out while the bundle continues preparing.
// Expose its real ID for get/save, never submit another download or invent a file.
async function saveBundle(kit: WechatKit, op: Operation, args: string[], kind: 'zip' | 'dir', wait?: number) {
  const directory = kind === 'dir'
  return saveDownload(kit, op, async target => {
    const result = await op.run([...args, '--output', target, '--format', kind, ...option('--wait', wait)])
    if (noFileReceipt in result) return result
    if (wait !== undefined && result.state === 'preparing' && result.clientWaitExpired === true) {
      return { ...bundleStatus(result), retryable: false }
    }
    if (result.state !== 'ready' || result.output !== target) throw new Error()
    return result
  }, { extension: 'zip', directory, optional: wait !== undefined })
}

export const downloadActions = {
  download: action('query', { ...source, format, dryRun: flag, wait: z.int().min(0).max(300).default(60) },
    (p, op, kit) => {
      const args = downloadArgs(p)
      if (p.dryRun) return [...args, '--dry-run', '--format', p.format]
      return saveBundle(kit, op, args, p.format, p.wait)
    }),
  'download-detach': action('write', { ...source, ...keys }, async (p, op) =>
    bundleStatus(await op.run([...downloadArgs(p), '--detach']))),
  'downloads-get': action('query', bundle, p => ['messages', 'downloads', 'get', bundleId(p)]),
  'downloads-save': action('query', { ...bundle, format }, (p, op, kit) =>
    saveBundle(kit, op, ['messages', 'downloads', 'save', bundleId(p)], p.format)),
  'downloads-cancel': action('write', { ...bundle, ...keys }, p => ['messages', 'downloads', 'cancel', bundleId(p)]),
}

const appId = z.string().regex(/^wx[0-9a-f]{16}$/).optional()
const program = { appId, id: appId }
export const miniprogram = domain({
  info: action('query', program, p => ['miniprogram', 'info', one('小程序 AppID', p.appId, p.id)]),
  fetch: action('query', { ...program, unpack: flag }, (p, op, kit) => {
    const app = one('小程序 AppID', p.appId, p.id)
    return saveDownload(kit, op, async target => {
      const result = await op.run(['miniprogram', 'fetch', app, p.unpack ? '--unpack' : '--output', target])
      if (result.appId !== app) throw new WechatDenied('小程序下载回执与请求不符。')
      return result
    }, p.unpack ? { directory: true } : { extension: 'wxapkg' })
  }),
})
