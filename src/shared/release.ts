import { isUtf8 } from 'node:buffer'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { z } from 'zod'

const maxPayload = 8 * 1024 * 1024
const maxFiles = 512
const maxUnpacked = 16 * 1024 * 1024
export const MAX_MANIFEST_BYTES = 16 * 1024
export const MAX_RELEASE_BYTES = MAX_MANIFEST_BYTES + 1 + maxPayload
export const releaseWebFiles = ['dist/web/client.js', 'dist/web/spark.svg', 'dist/web/spark.png']
const requiredFiles = [
  'dist/src/main.js', 'dist/src/studio/index.js', 'dist/src/studio/host.js', 'dist/src/studio/friend-tools.js',
  'dist/src/relay/index.js',
  'dist/src/sdk/index.js', 'dist/src/sdk/protocol.js', 'dist/src/shared/team.js', ...releaseWebFiles,
]

export const versionPattern = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/
const hash = z.string().regex(/^[0-9a-f]{64}$/)
export const releaseNotes = z.string().min(1).max(2048)
  .refine(text => text.trim() === text && text.isWellFormed() && !text.includes('\0'))
const schema = z.strictObject({
  format: z.literal(1), app: z.literal('spark-harness'),
  version: z.string().regex(versionPattern), notes: releaseNotes, runtime: hash,
  size: z.int().positive().max(maxPayload), sha256: hash, signature: z.string().length(88),
})
export type ReleaseManifest = z.infer<typeof schema>

export function compareVersions(a: string, b: string) {
  if (!versionPattern.test(a) || !versionPattern.test(b)) throw new Error('版本号应为 X.Y.Z，例如 0.2.0')
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

/** Fixed field order; omit the signature when signing. No newline in the identity hash. */
export function manifestBytes(input: Omit<ReleaseManifest, 'signature'> & { signature?: string }) {
  const { format, app, version, notes, runtime, size, sha256, signature } = input
  return Buffer.from(JSON.stringify({ format, app, version, notes, runtime, size, sha256, signature }))
}

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
export const releaseId = (manifest: ReleaseManifest) => digest(manifestBytes(manifest))
export const releaseSize = (manifest: ReleaseManifest) => manifestBytes(manifest).length + 1 + manifest.size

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

export function parseReleaseManifest(input: unknown): ReleaseManifest {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new Error('更新清单格式无效')
  return parsed.data
}

export function verifyReleaseManifest(input: unknown, publicKey: string): ReleaseManifest {
  const manifest = parseReleaseManifest(input)
  const { signature, ...metadata } = manifest
  verifyReleaseSignature(manifestBytes(metadata), signature, publicKey)
  return manifest
}

// Lowercase ASCII components only. Prevent case aliases, device names, dependency
// shadowing and file/directory collisions even when the target is on Windows.
function allowedPath(path: string) {
  if (releaseWebFiles.includes(path)) return true
  if (path.length > 240 || !/^dist\/src\/(?:[a-z0-9][a-z0-9_-]*\/)*(?:[a-z0-9][a-z0-9_-]*\.)+js$/.test(path)) return false
  return !path.split('/').some(name => /^(?:node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/.test(name))
}

/** gzip of path<TAB>canonical-base64 lines; there are no links, modes or extraction directives. */
function unpack(payload: Buffer) {
  let contents: Buffer
  try { contents = gunzipSync(payload, { maxOutputLength: maxUnpacked }) }
  catch { throw new Error('更新载荷损坏或解压后过大') }
  const records = contents.toString('utf8').split('\n', maxFiles + 1)
  if (records.length > maxFiles) throw new Error('更新文件过多')
  const files = new Map<string, Buffer>()
  for (const record of records) {
    const tab = record.indexOf('\t')
    const path = record.slice(0, tab)
    if (tab < 1 || !allowedPath(path) || files.has(path)) throw new Error('更新文件路径无效或重复')
    const encoded = record.slice(tab + 1)
    const data = Buffer.from(encoded, 'base64')
    if (!data.length || data.length > 4 * 1024 * 1024 || data.toString('base64') !== encoded ||
      (path !== 'dist/web/spark.png' && (!isUtf8(data) || data.includes(0)))) {
      throw new Error('更新文件编码或大小无效')
    }
    files.set(path, data)
  }
  if (requiredFiles.some(path => !files.has(path))) throw new Error('更新包缺少工作台文件')
  return files
}

function readRelease(bytes: Buffer, readManifest: (input: unknown) => ReleaseManifest) {
  if (bytes.length > MAX_RELEASE_BYTES) throw new Error('更新包过大')
  const end = bytes.indexOf(10)
  if (end < 1 || end > MAX_MANIFEST_BYTES) throw new Error('更新清单缺失或过大')
  const line = bytes.subarray(0, end)
  let input: unknown
  try { input = JSON.parse(line.toString('utf8')) }
  catch { throw new Error('更新清单格式无效') }
  const manifest = readManifest(input)
  if (!line.equals(manifestBytes(manifest))) throw new Error('更新清单编码无效')
  const payload = bytes.subarray(end + 1)
  if (payload.length !== manifest.size || digest(payload) !== manifest.sha256) throw new Error('更新包长度或摘要不符')
  return { manifest, id: releaseId(manifest), files: unpack(payload) }
}

// Relay only: validate the archive without establishing publisher identity.
// Never expose unverified unpacked files to the client installation path.
export function inspectRelease(bytes: Buffer) {
  const { manifest, id } = readRelease(bytes, parseReleaseManifest)
  return { manifest, id }
}

export function verifyRelease(bytes: Buffer, publicKey: string) {
  return readRelease(bytes, input => verifyReleaseManifest(input, publicKey))
}
