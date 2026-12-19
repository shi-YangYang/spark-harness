import { createHash } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw } from 'node:zlib'
import { MAX_INSTALLER_BYTES } from '../shared/desktop-release.ts'
import { verifyAndroidManifest } from './android-manifest.ts'

const manifest = 'AndroidManifest.xml'
const dex = 'classes.dex'
type Entry = {
  name: string; local: number; flags: number; method: number; crc: number; packed: number; size: number
}
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Android 安装包格式无效')
}

async function read(file: FileHandle, offset: number, size: number) {
  const bytes = Buffer.allocUnsafe(size)
  const result = await file.read(bytes, 0, size, offset)
  check(result.bytesRead === size)
  return bytes
}

// Single-volume ZIP32 as emitted by the Android build. The signing block, if
// present, is before the central directory. Never inspect signatures or unpack paths.
async function directory(file: FileHandle, size: number) {
  const end = await read(file, size - 22, 22)
  check(end.readUInt32LE() === 0x06054b50 && !end.readUInt32LE(4) && !end.readUInt16LE(20))
  const count = end.readUInt16LE(10)
  const length = end.readUInt32LE(12)
  const offset = end.readUInt32LE(16)
  check(count >= 2 && count <= 8192 && count === end.readUInt16LE(8))
  check(length <= 2 * 1024 * 1024 && offset + length === size - 22)
  const bytes = await read(file, offset, length)
  const wanted = new Map<string, Entry>()
  let pos = 0
  for (let i = 0; i < count; i++) {
    check(bytes.readUInt32LE(pos) === 0x02014b50)
    const names = bytes.readUInt16LE(pos + 28)
    const next = pos + 46 + names + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32)
    const local = bytes.readUInt32LE(pos + 42)
    const packed = bytes.readUInt32LE(pos + 20)
    check(names && next <= length && !bytes.readUInt16LE(pos + 34) && local + 30 + names + packed <= offset)
    const name = bytes.toString('latin1', pos + 46, pos + 46 + names)
    if (name === manifest || name === dex) {
      check(!wanted.has(name))
      wanted.set(name, {
        name, local, packed, flags: bytes.readUInt16LE(pos + 8), method: bytes.readUInt16LE(pos + 10),
        crc: bytes.readUInt32LE(pos + 16), size: bytes.readUInt32LE(pos + 24),
      })
    }
    pos = next
  }
  const xml = wanted.get(manifest)
  const code = wanted.get(dex)
  check(pos === length && xml && code)
  return { xml, code, offset }
}

// Stream the two known entries only. Retain the bounded binary manifest and
// the DEX header, not the full bytecode. Check both advertised and actual sizes.
async function contents(file: FileHandle, entry: Entry, end: number, limit: number, keep: number) {
  const { local, name, flags, method, crc, packed, size } = entry
  check(!(flags & ~0x800) && (method === 0 || method === 8) && size > 0 && size <= limit && packed > 0 && packed <= limit)
  const head = await read(file, local, 30 + name.length)
  check(head.readUInt32LE() === 0x04034b50 && head.readUInt16LE(6) === flags && head.readUInt16LE(8) === method)
  check(head.readUInt32LE(14) === crc && head.readUInt32LE(18) === packed && head.readUInt32LE(22) === size)
  check(head.readUInt16LE(26) === name.length && head.toString('latin1', 30) === name)
  const start = local + head.length + head.readUInt16LE(28)
  check(start + packed <= end)
  const prefix = Buffer.allocUnsafe(Math.min(size, keep))
  let count = 0
  let checksum = 0
  async function consume(stream: AsyncIterable<Buffer>) {
    for await (const chunk of stream) {
      check(count + chunk.length <= size)
      if (count < prefix.length) chunk.copy(prefix, count)
      checksum = crc32(chunk, checksum)
      count += chunk.length
    }
  }
  const source = file.createReadStream({ start, end: start + packed - 1, autoClose: false })
  if (method === 8) {
    const inflate = createInflateRaw()
    await pipeline(source, inflate, consume)
    check(inflate.bytesWritten === packed)
  } else await consume(source)
  check(count === size && checksum === crc)
  return prefix
}

export async function verifyApk(file: FileHandle, { version, size, sha256 }: {
  version: string; size: number; sha256: string
}) {
  const before = await file.stat({ bigint: true })
  check(before.isFile() && before.nlink === 1n && before.size === BigInt(size) && size >= 22 && size <= MAX_INSTALLER_BYTES)
  check((await read(file, 0, 4)).readUInt32LE() === 0x04034b50)
  const { xml, code, offset } = await directory(file, size)
  const xmlLimit = 256 * 1024
  const bytes = await contents(file, xml, offset, xmlLimit, xmlLimit)
  const versionCode = verifyAndroidManifest(bytes, version)
  const header = await contents(file, code, offset, 64 * 1024 * 1024, 44)
  check(code.size >= 112 && /^dex\n0\d\d\0$/.test(header.toString('latin1', 0, 8)))
  check(header.readUInt32LE(32) === code.size && header.readUInt32LE(36) === 112 && header.readUInt32LE(40) === 0x12345678)

  const hash = createHash('sha256')
  for await (const chunk of file.createReadStream({ start: 0, end: size - 1, autoClose: false })) hash.update(chunk)
  const after = await file.stat({ bigint: true })
  check(hash.digest('hex') === sha256 && after.ctimeNs === before.ctimeNs && after.size === before.size)
  return versionCode
}
