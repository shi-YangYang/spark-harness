import { z } from 'zod'
import { WechatDenied, type Operation } from './access.ts'
import type { WechatKit } from './kit.ts'

export type DomainAction = {
  kind: 'query' | 'write'
  run(kit: WechatKit, op: Operation, payload: unknown): Promise<unknown>
}

// Each action owns its argument schema and permission. No payload key becomes a CLI flag.
export function action<const S extends z.ZodRawShape>(kind: DomainAction['kind'], fields: S,
  execute: (body: z.output<z.ZodObject<S>>, op: Operation, kit: WechatKit) => string[] | Promise<unknown>): DomainAction {
  const schema = z.strictObject(fields)
  return {
    kind,
    async run(kit, op, payload) {
      const parsed = schema.safeParse(payload)
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path[0]
        throw new WechatDenied(typeof field === 'string' && Object.hasOwn(fields, field)
          ? '请核对 ' + field + '，使用当前动作要求的参数。' : '请按当前动作填写 payload，不传其他选项。')
      }
      const command = execute(parsed.data, op, kit)
      return Array.isArray(command) ? op.run(command) : command
    },
  }
}

export const text = z.string().refine(s => s.isWellFormed() && !!s.trim() && !s.startsWith('-') && !s.includes('\0'))
export const id = text.refine(s => !/[\s\\/]/u.test(s))
export const numericId = z.union([id, z.int().nonnegative().transform(String)])
export const ids = z.union([id.transform(value => [value]), z.array(id).min(1)])
export const flag = z.boolean().optional()
export const paging = { search: text.optional(), cursor: id.optional(), limit: z.int().positive().optional() }
const key = id.max(200).optional()
export const keys = { idempotencyKey: key, idempotency_key: key }

export function option(name: string, value?: string | boolean | number) {
  return value === undefined ? [] : [name, String(value)]
}

export function mutation(op: Operation, body: { idempotencyKey?: string; idempotency_key?: string }, wait = 30) {
  return ['--idempotency-key', body.idempotencyKey ?? body.idempotency_key ?? op.requestId, '--wait', String(wait)]
}

export function one<T>(field: string, ...values: (T | undefined)[]) {
  const entries = values.filter(value => value !== undefined)
  if (entries.length !== 1) throw new WechatDenied('请只填写一项' + field + '。')
  return entries[0]
}

export function domain(entries: Record<string, DomainAction>) {
  const actions = Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, entry.kind]))
  return {
    actions,
    async execute(kit: WechatKit, op: Operation, name: string, payload: Record<string, unknown>) {
      if (!Object.hasOwn(entries, name)) throw new WechatDenied('不支持的微信动作。')
      return entries[name].run(kit, op, payload)
    },
  }
}
