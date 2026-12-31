import { createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'

export const MAX_MANIFEST_BYTES = 16 * 1024
export const versionPattern = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/
export const releaseNotes = z.string().min(1).max(2048)
  .refine(text => text.trim() === text && text.isWellFormed() && !text.includes('\0'))

export function compareVersions(a: string, b: string) {
  if (!versionPattern.test(a) || !versionPattern.test(b)) throw new Error('版本号应为 X.Y.Z，例如 0.2.0')
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export function parseReleasePublicKey(value: string) {
  try {
    const key = createPublicKey({ key: Buffer.from(value, 'base64'), type: 'spki', format: 'der' })
    if (key.asymmetricKeyType === 'ed25519' && key.export({ type: 'spki', format: 'der' }).toString('base64') === value) {
      return key
    }
  } catch { /* Treat malformed DER and wrong key types alike. */ }
  throw new Error('请将 SPARK_UPDATE_PUBLIC_KEY 设置为发行方提供的 Ed25519 公钥')
}

export function verifyReleaseSignature(message: Buffer, signature: string, publicKey: string) {
  const bytes = Buffer.from(signature, 'base64')
  if (bytes.length !== 64 || bytes.toString('base64') !== signature ||
    !verify(null, message, parseReleasePublicKey(publicKey), bytes)) {
    throw new Error('更新签名无效，请检查发行公钥')
  }
}
