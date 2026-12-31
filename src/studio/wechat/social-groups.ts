import { z } from 'zod'
import { action, flag, id, ids, keys, mutation, numericId, one, option, paging, text } from './domain-actions.ts'
import { saveDownload } from './transfers.ts'

const named = { id, name: text.optional(), displayName: text.optional() }
const pinId = numericId.refine(value => /^\d+$/.test(value) && Number(value) <= 0xffffffff)

function admins(change: 'add' | 'remove') {
  return action('write', { id, member: id.optional(), wxid: id.optional() },
    p => ['groups', 'admins', change, p.id, one('成员 ID', p.member, p.wxid)])
}

function members(change: 'add' | 'remove') {
  return action('write', { id, members: ids, ...keys }, (p, op) =>
    ['groups', 'members', change, p.id, ...p.members, ...mutation(op, p, 45)])
}

export const groups = {
  lookup: action('query', { id: id.optional(), room: id.optional() },
    p => ['groups', 'lookup', one('群 ID', p.id, p.room)]),
  get: action('query', { id }, p => ['groups', 'get', p.id]),
  refresh: action('query', { id }, p => ['groups', 'refresh', p.id, '--wait', '30']),
  create: action('write', { members: z.array(id).min(2).max(40), name: text.optional(), ...keys },
    (p, op) => ['groups', 'create', ...p.members, ...option('--name', p.name), ...mutation(op, p, 45)]),
  rename: action('write', { ...named, ...keys },
    (p, op) => ['groups', 'rename', p.id, one('群名', p.name, p.displayName), ...mutation(op, p)]),
  remark: action('write', { id, remark: text.optional(), clear: flag },
    p => ['groups', 'remark', p.id, one('群备注或清除标记', p.remark, p.clear ? '--clear' : undefined), '--wait', '25']),
  'my-name': action('write', named, p => ['groups', 'my-name', p.id, one('群昵称', p.name, p.displayName), '--wait', '30']),
  leave: action('write', { id, ...keys }, (p, op) => ['groups', 'leave', p.id, ...mutation(op, p)]),
  'join-approval': action('write', { id, approval: z.enum(['on', 'off']) },
    p => ['groups', 'join-approval', p.id, p.approval]),
  announce: action('write', { id, text, ...keys }, (p, op) => ['groups', 'announce', p.id, p.text, ...mutation(op, p)]),
  'clear-announcement': action('write', { id }, p => ['groups', 'clear-announcement', p.id, '--wait', '30']),
  'admins-add': admins('add'),
  'admins-remove': admins('remove'),
  'members-add': members('add'),
  'members-remove': members('remove'),
  'members-list': action('query', { id, ...paging },
    p => ['groups', 'members', 'list', p.id, '--limit', String(p.limit ?? 100),
      ...option('--search', p.search), ...option('--cursor', p.cursor)]),
  'members-get': action('query', { id, username: id.optional(), member: id.optional() },
    p => ['groups', 'members', 'get', p.id, one('成员 ID', p.username, p.member)]),
  'pins-list': action('query', { id }, p => ['groups', 'pins', 'list', p.id]),
  'pins-add': action('write', { id, messageId: id, replaceEarliest: flag },
    p => ['groups', 'pins', 'add', p.id, p.messageId, ...(p.replaceEarliest ? ['--replace-earliest'] : [])]),
  'pins-remove': action('write', { id, pinId }, p => ['groups', 'pins', 'remove', p.id, p.pinId]),
  'qr-code': action('query', { id }, (p, op, kit) =>
    saveDownload(kit, op, target => op.run(['groups', 'qr-code', p.id, '--output', target]))),
  'save-to-contacts': action('write', { id }, p => ['groups', 'save-to-contacts', p.id]),
  'remove-from-contacts': action('write', { id }, p => ['groups', 'remove-from-contacts', p.id]),
}
