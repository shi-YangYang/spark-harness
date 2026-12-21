import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { type FileHandle, lstat, open } from 'node:fs/promises'
import { z } from 'zod'
import { MAX_MANIFEST_BYTES, releaseNotes, verifyReleaseSignature, versionPattern } from './release.ts'

export const desktopTargets = ['darwin-arm64', 'win32-x64'] as const
export type DesktopTarget = typeof desktopTargets[number]
export const MAX_INSTALLER_BYTES = 512 * 1024 * 1024
export const MAX_DESKTOP_BYTES = MAX_MANIFEST_BYTES + 1 + MAX_INSTALLER_BYTES
export const desktopVersion = z.string().regex(versionPattern).refine(value => value.split('.').every(n => Number(n) <= 65535))

const schema = z.strictObject({
  format: z.literal(2), app: z.literal('spark-harness'), kind: z.literal('desktop'), target: z.enum(desktopTargets),
  version: desktopVersion,
  notes: releaseNotes, size: z.int().positive().max(MAX_INSTALLER_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/), signature: z.string().length(88),
})
export type DesktopManifest = z.infer<typeof schema>
type SignedFields = Omit<DesktopManifest, 'signature'>

// Only these fields, in this order, participate in signing. The ID also binds the signature.
export function desktopManifestBytes(input: SignedFields & { signature?: string }) {
  const { format, app, kind, target, version, notes, size, sha256, signature } = input
  return Buffer.from(JSON.stringify({ format, app, kind, target, version, notes, size, sha256, signature }))
}

export function desktopReleaseId(manifest: DesktopManifest) {
  return createHash('sha256').update(desktopManifestBytes(manifest)).digest('hex')
}

export function parseDesktopManifest(input: unknown, target: DesktopTarget): DesktopManifest {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new Error('整应用更新清单格式无效')
  if (parsed.data.target !== target) throw new Error('安装包与目标平台不符')
  return parsed.data
}

export function verifyDesktopManifest(input: unknown, publicKey: string, target: DesktopTarget): DesktopManifest {
  const manifest = parseDesktopManifest(input, target)
  const { signature, ...metadata } = manifest
  verifyReleaseSignature(desktopManifestBytes(metadata), signature, publicKey)
  return manifest
}

export function installerName(version: string, target: DesktopTarget) {
  return 'Spark-Harness-' + version + '-' + target + (target === 'darwin-arm64' ? '.dmg' : '.exe')
}

export async function openInstaller(path: string) {
  const before = await lstat(path, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n) throw new Error('安装包必须是独立的普通文件')
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const after = await file.stat({ bigint: true })
    if (after.dev !== before.dev || after.ino !== before.ino) throw new Error('安装包已更改')
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

// Match the UDIF trailer or the PE bootstrapper and NSIS first header, without mounting or executing the file.
// The NSIS bootstrapper itself may be 32-bit even though the bundled application is Windows x64.
async function matchesContainer(file: FileHandle, { size, target }: Pick<DesktopManifest, 'size' | 'target'>) {
  if (size < 512) return false
  if (target === 'darwin-arm64') {
    const trailer = Buffer.alloc(12)
    await file.read(trailer, 0, trailer.length, size - 512)
    return trailer.readUInt32BE(0) === 0x6b6f6c79 && trailer.readUInt32BE(8) === 512 // koly
  }
  const head = Buffer.alloc(Math.min(size, 1024 * 1024))
  await file.read(head, 0, head.length, 0)
  const pe = head.readUInt32LE(60)
  return head.readUInt16LE(0) === 0x5a4d && pe >= 64 && pe + 4 <= head.length &&
    head.readUInt32LE(pe) === 0x4550 && head.indexOf(Buffer.from('\xef\xbe\xad\xdeNullsoftInst', 'latin1'), pe) > pe
}

/** Hash the same checked file descriptor both when issuing and when verifying a manifest. */
export async function desktopInstallerDigest(file: FileHandle, manifest: Pick<DesktopManifest, 'size' | 'target'>) {
  const before = await file.stat({ bigint: true })
  if (!before.isFile() || before.nlink !== 1n || before.size !== BigInt(manifest.size) ||
    manifest.size > MAX_INSTALLER_BYTES) throw new Error('安装包类型或长度不符')
  if (!await matchesContainer(file, manifest)) throw new Error('安装文件格式与目标平台不符')
  const hash = createHash('sha256')
  const contents = file.createReadStream({ autoClose: false, start: 0, end: manifest.size - 1 })
  for await (const chunk of contents) hash.update(chunk)
  const after = await file.stat({ bigint: true })
  if (after.ctimeNs !== before.ctimeNs || after.size !== before.size) throw new Error('安装包已更改或 SHA-256 校验失败')
  return hash.digest('hex')
}

/** Verify the raw installer, not the .spark envelope. Verify the signed manifest separately before trusting it. */
export async function verifyDesktopInstaller(source: string | FileHandle, manifest: Pick<DesktopManifest, 'size' | 'target' | 'sha256'>) {
  const file = typeof source === 'string' ? await openInstaller(source) : source
  try {
    if (await desktopInstallerDigest(file, manifest) !== manifest.sha256) throw new Error('安装包已更改或 SHA-256 校验失败')
  } finally {
    if (typeof source === 'string') await file.close()
  }
}
