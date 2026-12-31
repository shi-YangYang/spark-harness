import { existsSync } from 'node:fs'
import { z } from 'zod'
import { WechatDenied, type Operation } from './access.ts'
import type { WechatKit } from './kit.ts'
import { action, flag, id, keys, mutation, numericId, one, option, paging, text } from './domain-actions.ts'
import { saveDownload, withUploads } from './transfers.ts'

const contact = { id: id.optional(), wxid: id.optional() }
const privacy = { chatsOnly: flag, hideMyPosts: flag, hideTheirPosts: flag }
const change = {
  ...contact, ...privacy, starred: flag, blocked: flag, labels: z.array(numericId).optional(), clearLabels: flag,
  remark: text.optional(), clearRemark: flag, description: text.optional(), clearDescription: flag,
  remarkImage: text.optional(), remarkImagePath: text.optional(), remarkImageMediaPath: text.optional(), clearRemarkImage: flag,
}

function privacyArgs(p: z.output<z.ZodObject<typeof privacy>>) {
  return [...option('--chats-only', p.chatsOnly), ...option('--hide-my-posts', p.hideMyPosts),
    ...option('--hide-their-posts', p.hideTheirPosts)]
}

function setContact(p: z.output<z.ZodObject<typeof change>>, op: Operation, kit: WechatKit) {
  const target = one('联系人 ID', p.id, p.wxid)
  const changes = [privacyArgs(p), option('--starred', p.starred), option('--blocked', p.blocked),
    option('--remark', p.remark), option('--description', p.description)]
  if (p.labels) changes.push(p.labels.length ? ['--labels', p.labels.join(',')] : ['--clear-labels'])
  if (p.clearLabels) changes.push(['--clear-labels'])
  if (p.clearRemark) changes.push(['--clear-remark'])
  if (p.clearDescription) changes.push(['--clear-description'])
  if (p.clearRemarkImage) changes.push(['--clear-remark-image'])
  const selected = changes.filter(args => args.length)
  const images = [p.remarkImage, p.remarkImagePath, p.remarkImageMediaPath].filter(path => path !== undefined)
  if (images.length + selected.length !== 1) throw new WechatDenied('set 一次只修改一类联系人设置，清除和设置不能同时使用。')
  const args = ['contacts', 'set', target]
  if (!images.length) return [...args, ...selected[0], '--wait', '30']
  return withUploads(kit, op, [{ kind: 'image', path: images[0] }], ([file], guarded) =>
    guarded.run([...args, '--remark-image', file.mediaPath, '--wait', '30']))
}

export const contacts = {
  get: action('query', contact, p => ['contacts', 'get', one('联系人 ID', p.id, p.wxid)]),
  search: action('query', { query: text, group: id.optional() }, async (p, op) => {
    const { displayName, contactId, recipientRef, expiresAt, source, request } =
      await op.run(['contacts', 'search', p.query, ...option('--group', p.group)])
    return { displayName, contactId, recipientRef, expiresAt, source, request }
  }),
  lookup: action('query', { ids: z.array(id).min(1).max(2) }, p => ['contacts', 'lookup', ...p.ids]),
  refresh: action('query', contact, p => ['contacts', 'refresh', one('联系人 ID', p.id, p.wxid), '--wait', '30']),
  set: action('write', change, setContact),
  remove: action('write', contact, p => ['contacts', 'remove', one('联系人 ID', p.id, p.wxid), '--wait', '30']),
}

export const labels = {
  list: action('query', {}, () => ['contacts', 'labels', 'list']),
  refresh: action('query', {}, () => ['contacts', 'labels', 'refresh', '--wait', '30']),
  create: action('write', { name: text }, p => ['contacts', 'labels', 'create', p.name, '--wait', '25']),
  rename: action('write', { id: numericId, name: text }, p => ['contacts', 'labels', 'rename', p.id, p.name, '--wait', '25']),
  delete: action('write', { id: numericId }, p => ['contacts', 'labels', 'delete', p.id, '--wait', '25']),
}

const request = { id, expectedVersion: id }
function localDelete(name: 'cancel' | 'ignore') {
  return action('write', request, async (p, op) => {
    const result = await op.run(['contacts', 'requests', 'delete', p.id, '--expected-version', p.expectedVersion])
    return { ...result, action: name, localOnly: true, remoteApplied: false, remoteCanceled: false, remoteRejected: false }
  })
}

export const requests = {
  list: action('query', { ...paging, direction: z.enum(['incoming', 'outgoing']).optional(), actionable: flag },
    p => ['contacts', 'requests', 'list', ...option('--direction', p.direction), ...(p.actionable ? ['--actionable'] : []),
      ...option('--search', p.search), '--limit', String(p.limit ?? 50), ...option('--cursor', p.cursor)]),
  get: action('query', { id }, p => ['contacts', 'requests', 'get', p.id]),
  send: action('write', { recipientRef: id, message: text, ...privacy, ...keys }, (p, op) =>
    ['contacts', 'requests', 'send', p.recipientRef, '--message', p.message, ...privacyArgs(p), ...mutation(op, p)]),
  accept: action('write', { ...request, ...privacy, ...keys }, (p, op) =>
    ['contacts', 'requests', 'accept', p.id, '--expected-version', p.expectedVersion, ...privacyArgs(p), ...mutation(op, p)]),
  reject: action('write', { ...request, ...keys }, async (p, op) => {
    const result = await op.run(['contacts', 'requests', 'reject', p.id, '--expected-version', p.expectedVersion, ...mutation(op, p, 35)])
    const details = result.result as Record<string, unknown> | undefined
    if (result.state !== 'succeeded' || details?.remoteOutcome !== 'accepted') {
      return { ...result, status: 'unknown', retryable: false, message: '未确认微信已拒绝好友申请，请核对当前申请状态，不自动重试。' }
    }
    return { ...result, action: 'reject', remoteApplied: true, remoteRejected: true, localOnly: false }
  }),
  cancel: localDelete('cancel'),
  ignore: localDelete('ignore'),
}

export const remarkImage = action('query', { contact_id: id }, (p, op, kit) =>
  saveDownload(kit, op, target => op.run(['contacts', 'remark-image', '--output', target, p.contact_id])))

export const avatar = action('query', { kind: z.enum(['self', 'contact', 'group']).optional(), target: id.optional() },
  (p, op, kit) => saveDownload(kit, op, async output => {
    if (p.kind === 'self') return op.run(['me', 'avatar', 'get', '--output', output])
    const target = one('联系人或群 ID', p.target)
    // Both contacts and rooms use the contact avatar cache. Refresh only populates it.
    const read = () => op.run(['contacts', 'avatar', target, '--output', output, '--wait', '15'])
    try { return await read() }
    catch (error) {
      op.check()
      if (existsSync(output)) throw error
      await op.run(['contacts', 'avatar', target, '--refresh', '--wait', '20'])
      return read()
    }
  }))
