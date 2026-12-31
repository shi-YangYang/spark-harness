import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { sensitive } from '../public-files.ts'
import { WechatDenied } from './access.ts'
import { safeResult, type WechatKit } from './kit.ts'

const memory = z.strictObject({
  id: z.uuid(), memory_key: z.string().nullable(), content: z.string(), created_at: z.int(), updated_at: z.int(),
})
const profile = z.strictObject({
  note: z.string().nullable(), tags: z.array(z.string()), profile: z.record(z.string(), z.json()),
  updated_at: z.int().nullable(), memories: z.array(memory),
})

function load(current: unknown): z.infer<typeof profile> {
  if (current === undefined) return { note: null, tags: [], profile: {}, updated_at: null, memories: [] }
  return profile.parse(current)
}

// The read-side redactor must not hide a secret only *after* it was persisted.
// Check a single bounded entry at a time, not the whole memory history.
function validate(value: unknown) {
  const serialized = JSON.stringify(value)
  if (sensitive.test(serialized.normalize('NFKC')) || serialized !== JSON.stringify(safeResult(value))) {
    throw new WechatDenied('请勿在本机微信资料和记忆中保存凭据、私有路径或二进制内容。')
  }
}

function clean(raw: string, max: number) {
  const value = raw.trim()
  if (!value.isWellFormed() || value.includes('\0') || Array.from(value).length > max) {
    throw new WechatDenied('请提供不超过 ' + max + ' 个字符的有效文本。')
  }
  return value
}

export function registerMemory({ tool, storage }: WechatKit) {
  tool('query', 'wx_get_user_profile', '查看当前登录本人在 Spark 本机保存的备注、标签、扩展资料和记忆，不读取微信聊天或联系人。', {
    wxid: { type: 'string', description: '请省略。仅支持当前登录本人。' },
  }, async (op, { wxid }) => {
    if (wxid !== undefined && !op.session.isSelf?.(wxid)) throw new WechatDenied('只能查看当前登录本人的本机资料。')
    return storage.profile(op, current => {
      const data = load(current)
      return { result: { ...data, memory_count: data.memories.length } }
    })
  })

  tool('write', 'wx_remember', '按本人要求保存一条本机微信记忆，不修改微信资料。不要保存凭据。需完全权限。', {
    content: { type: 'string', required: true, description: '记忆内容，最多 2000 个字符。' },
    key: { type: 'string', description: '可选。相同键替换原记忆；限 64 个英文字母、数字、点、下划线或短横线，忽略大小写。' },
  }, async (op, args) => {
    const content = clean(args.content, 2000)
    const key = args.key?.trim().toLowerCase() || null
    if (!content || key !== null && !/^[a-z0-9_.-]{1,64}$/.test(key)) throw new WechatDenied('请核对记忆内容和 key。')
    validate({ [key ?? 'content']: content })
    return storage.profile(op, current => {
      const data = load(current)
      const index = key === null ? -1 : data.memories.findIndex(item => item.memory_key === key)
      const previous = index === -1 ? undefined : data.memories.splice(index, 1)[0]
      const now = Date.now()
      const result = { id: previous?.id ?? randomUUID(), memory_key: key, content,
        created_at: previous?.created_at ?? now, updated_at: now }
      data.memories.unshift(result)
      return { result, update: data }
    })
  })

  tool('write', 'wx_update_profile', '按本人要求修改本机微信资料。至少填一项；不改微信公开资料或联系人备注。需完全权限。', {
    note: { type: 'string', description: '备注，最多 2000 个字符；空字符串清除。' },
    tags: { type: 'array', items: { type: 'string' }, description: '替换标签，最多 50 个，每个不超过 32 个字符。' },
    profile: { type: 'object', additionalProperties: true, description: '替换扩展资料，最多 8 KiB 的 JSON 对象，不含凭据。' },
  }, async (op, args) => {
    if (args.note === undefined && !args.tags && !args.profile) throw new WechatDenied('请填写 note、tags 或 profile。')
    const tags = args.tags && [...new Set(args.tags.map(tag => clean(tag, 32)).filter(Boolean))]
    if (tags && tags.length > 50) throw new WechatDenied('标签最多 50 个。')
    if (args.profile && Buffer.byteLength(JSON.stringify(args.profile)) > 8192) throw new WechatDenied('扩展资料不能超过 8 KiB。')
    validate(args)
    const note = args.note === undefined ? undefined : clean(args.note, 2000) || null
    return storage.profile(op, current => {
      const data = load(current)
      if (note !== undefined) data.note = note
      if (tags) data.tags = tags
      if (args.profile) data.profile = args.profile
      data.updated_at = Date.now()
      const result = { note: data.note, tags: data.tags, profile: data.profile, updated_at: data.updated_at }
      return { result, update: data }
    })
  })
}
