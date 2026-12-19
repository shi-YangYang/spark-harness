import { ECDH } from 'node:crypto'
import { z } from 'zod'

// The relay knows only connection metadata and ciphertext. Workbench DTOs and
// the code that holds private keys stay out of the standalone relay package.
export const MOBILE_BYTES = 88 * 1024
export const MOBILE_LIFETIME = 15_000
export const MOBILE_DEVICES = 8
const id = z.uuidv4()
const time = z.int().positive()

function binary(minimum: number, maximum = minimum) {
  return z.string().min(Math.ceil(minimum * 4 / 3)).max(Math.ceil(maximum * 4 / 3)).refine(text => {
    const bytes = Buffer.from(text, 'base64url')
    return bytes.length >= minimum && bytes.length <= maximum && bytes.toString('base64url') === text
  })
}

const publicKey = binary(65).refine(text => {
  try {
    const point = Buffer.from(text, 'base64url')
    const converted = ECDH.convertKey(point, 'prime256v1')
    return point[0] === 4 && Buffer.isBuffer(converted) && converted.equals(point)
  } catch { return false }
})
const name = z.string().trim().min(1).max(48).regex(/^[^/\\\p{Cc}\p{Cf}]+$/u)
const computers = z.strictObject({ computers: z.array(z.strictObject({ id, name })).max(MOBILE_DEVICES) })
const connected = z.strictObject({ channelId: id, publicKey, serverTime: time })
const clock = z.strictObject({ serverTime: time })
const ok = z.strictObject({ ok: z.literal(true) })

export const mobileOpen = z.strictObject({ name, publicKey })
export const mobileComputer = z.strictObject({ computerId: id })
export const mobileConnect = mobileComputer.extend({ publicKey })
export const mobileChannel = mobileComputer.extend({ channelId: id })
export const mobileHeader = mobileChannel.extend({ requestId: id, expiresAt: time })
export const mobileEnvelope = mobileHeader.extend({ iv: binary(12), data: binary(16, MOBILE_BYTES + 16) })
const poll = z.strictObject({
  connections: z.int().min(0).max(MOBILE_DEVICES), active: z.array(id).max(MOBILE_DEVICES),
  request: z.strictObject({ publicKey, envelope: mobileEnvelope }).nullable(),
})

export type MobileComputer = z.infer<typeof computers>['computers'][number]
export type MobileChannel = z.infer<typeof mobileChannel>
export type MobileHeader = z.infer<typeof mobileHeader>
export type MobileEnvelope = z.infer<typeof mobileEnvelope>
export type MobileDelivery = NonNullable<z.infer<typeof poll>['request']>

export function mobileTransport(request: <T>(path: string, schema: z.ZodType<T>, body?: unknown, signal?: AbortSignal) => Promise<T>) {
  return {
    computers: (signal?: AbortSignal) => request('computers', computers, undefined, signal),
    open: (body: z.infer<typeof mobileOpen>, signal?: AbortSignal) => request('open', mobileComputer, body, signal),
    poll: (computerId: string, signal?: AbortSignal) => request('poll', poll, { computerId }, signal),
    claim: (body: MobileHeader, signal?: AbortSignal) => request('claim', clock, body, signal),
    reply: (body: MobileEnvelope, signal?: AbortSignal) => request('reply', ok, body, signal),
    close: (computerId: string, signal?: AbortSignal) => request('close', ok, { computerId }, signal),
    connect: (body: z.infer<typeof mobileConnect>, signal?: AbortSignal) => request('connect', connected, body, signal),
    pulse: (body: MobileChannel, signal?: AbortSignal) => request('pulse', clock, body, signal),
    call: (body: MobileEnvelope, signal?: AbortSignal) => request('call', mobileEnvelope, body, signal),
    cancel: (body: MobileHeader, signal?: AbortSignal) => request('cancel', ok, body, signal),
    disconnect: (body: MobileChannel, signal?: AbortSignal) => request('disconnect', ok, body, signal),
  }
}
