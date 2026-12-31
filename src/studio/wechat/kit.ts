import type { InferArgs, ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import { sensitive } from '../public-files.ts'
import type { Operation, WechatAction } from './access.ts'
import type { attachments } from './attachments.ts'
import type { sender } from './send.ts'
import type { WechatStorage } from './storage.ts'

export type WechatKit = {
  tool<const S extends ParameterSchemaSpec>(
    kind: WechatAction | ((args: InferArgs<S>) => WechatAction), name: string,
    description: string, parameters: S, action: (op: Operation, args: InferArgs<S>) => Promise<unknown>,
  ): void
  storage: WechatStorage
  files: ReturnType<typeof attachments>
  send: ReturnType<typeof sender>
}

// Domains select the useful fields. This last boundary keeps native diagnostics,
// transient files and binary payloads out of the model's inline tool response.
const privateField = /(?:token|secret|password|passwd|credential|cookie|authorization|privatekey|apikey|accesskey|base64|qrpng|binary|filepath|outputdir|directory|receiptpath|localpath|rawerror|rawdata|errormessage|refusal|diagnostic|stderr|readstateversion|ownusername)|^(?:headers|config|server|raw|error|stack|avatar|path|paths|output|outputpath|key|account|accountid|datadir|encryptionkey|aeskey)$/
const pathValue = /^(?:[a-z]:[\\/]|[\\/]|file:|\.\.?[\\/]|~[\\/])|(?:^|[\s=:："'(])(?:[a-z]:\\|\/(?:private|var|tmp|Users|home|etc)\/)|Submission receipt:/i
const inlineBinary = /^(?:data:[^,]*;base64,|[A-Za-z0-9+/_-]{1024,}={0,2}$)/

export function safeResult(value: unknown): unknown {
  let remaining = 39_960
  let truncated = false
  function project(item: unknown, depth = 0, field = ''): unknown {
    if (remaining <= 0 || depth > 16) { truncated = true; return }
    if (typeof item === 'string') {
      if (sensitive.test(item) || pathValue.test(item) || (inlineBinary.test(item) && !/^(?:recipientref|(?:next|previous)?cursor)$/.test(field))) return
    } else if (item !== null && typeof item === 'object') {
      if (ArrayBuffer.isView(item) || item instanceof ArrayBuffer) return
      remaining -= 2
      if (Array.isArray(item)) {
        const rows = []
        for (const row of item) {
          if (rows.length) remaining--
          if (remaining <= 0) { truncated = true; break }
          const child = project(row, depth + 1)
          if (child !== undefined) rows.push(child)
        }
        return rows
      }
      const body: Record<string, unknown> = {}
      let first = true
      for (const [key, entry] of Object.entries(item)) {
        if (key === '__proto__' || key === 'constructor' || pathValue.test(key) || sensitive.test(key)) continue
        const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '')
        if (key !== 'file_path' && key !== 'dsh_path' && (privateField.test(normalized) || normalized.endsWith('path'))) continue
        if (entry === undefined || (normalized.endsWith('bytes') && Array.isArray(entry))) continue
        remaining -= JSON.stringify(key).length + (first ? 1 : 2)
        first = false
        if (remaining <= 0) { truncated = true; break }
        const child = project(entry, depth + 1, normalized)
        if (child !== undefined) body[key] = child
      }
      return body
    } else if (item !== null && typeof item !== 'boolean' && !Number.isFinite(item)) return
    const size = JSON.stringify(item).length
    if (size > remaining) { truncated = true; return }
    remaining -= size
    return item
  }
  const body = project(value)
  if (!truncated) return body
  if (Array.isArray(body)) return { items: body, truncated }
  if (body && typeof body === 'object') return { ...body, truncated }
  return { truncated }
}
