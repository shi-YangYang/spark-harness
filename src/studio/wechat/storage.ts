import { createHash, randomUUID } from 'node:crypto'
import { constants, linkSync, lstatSync, mkdirSync, realpathSync, renameSync, unlinkSync, type BigIntStats } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { publicFiles, version } from '../public-files.ts'
import type { Operation } from './access.ts'

const maxBytes = 25 * 1024 * 1024
export const bundleBytes = 200 * 1024 * 1024
type Bucket = 'messages' | 'attachments'
type Staged = { path: string; temp: string; stat: BigIntStats; published: boolean }
export type WechatStorage = ReturnType<typeof wechatStorage>

export function inspect(path: string, limit = maxBytes) {
  const stat = lstatSync(path, { bigint: true })
  if (!stat.isFile() || stat.nlink !== 1n || stat.size <= 0n || stat.size > limit ||
      realpathSync.native(path) !== path) throw new Error()
  return stat
}

// Verify a single open descriptor against both sides of the read. In particular a
// link in a parent component cannot move the checked data across the boundary.
export async function read(path: string, limit = maxBytes) {
  const stamp = version(inspect(path, limit))
  const check = () => { if (version(inspect(path, limit)) !== stamp) throw new Error() }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat({ bigint: true })
    if (version(stat) !== stamp) throw new Error()
    check()
    const bytes = Buffer.alloc(Number(stat.size))
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) throw new Error()
      offset += bytesRead
    }
    if (version(await file.stat({ bigint: true })) !== stamp) throw new Error()
    check()
    return { bytes, check }
  } finally { await file.close() }
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino
}

function removeOwn(path: string, stat: BigIntStats) {
  const current = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (current?.isFile() && sameFile(current, stat) && realpathSync.native(path) === path) unlinkSync(path)
}

// Never follow a linked ancestor, including native itself, while making the account tree.
function privateDirectory(home: string, key: string, bucket: Bucket | 'profile') {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error()
  let path = home
  for (const name of ['native', 'wechat', key, bucket]) {
    if (realpathSync.native(path) !== path) throw new Error()
    path = join(path, name)
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (!entry) mkdirSync(path, { mode: 0o700 })
    else if (!entry.isDirectory()) throw new Error()
  }
  return path
}

async function stage(op: Operation, path: string, bytes: Buffer, check: () => void, pending: Staged[]) {
  check()
  const temp = join(dirname(path), '.wechat-' + randomUUID())
  const file = await open(temp, 'wx', 0o600)
  try {
    const item: Staged = { path, temp, stat: await file.stat({ bigint: true }), published: false }
    pending.push(item)
    check()
    if (!item.stat.isFile() || item.stat.nlink !== 1n || realpathSync.native(temp) !== temp ||
        version(item.stat) !== version(lstatSync(temp, { bigint: true }))) throw new Error()
    await file.writeFile(bytes, { signal: op.signal })
    item.stat = await file.stat({ bigint: true })
  } finally { await file.close() }
}

export function wechatStorage(home: string, launchDirectory: string) {
  const root = realpathSync.native(home)
  const allowed = publicFiles(root, launchDirectory)

  function guard(op: Operation, path: string) {
    op.check()
    if (!allowed(op.cwd, path) || realpathSync.native(op.cwd) !== op.cwd) throw new Error()
  }

  async function save(op: Operation, bucket: Bucket, bytes: Buffer, extension: string) {
    const limit = extension === 'zip' ? bundleBytes : maxBytes
    if (!/^[a-z0-9]{1,10}$/.test(extension) || bytes.length > limit) throw new Error()
    const key = op.session.storageKey
    const name = 'wechat-' + createHash('sha256').update(bytes).digest('hex') + '.' + extension
    const exported = op.exportToWorkspace ? 'wechat-' + randomUUID() + '.' + extension : undefined
    if (exported) guard(op, join(op.cwd, exported))
    else op.check()
    const dir = privateDirectory(root, key, bucket)
    const folder = lstatSync(dir, { bigint: true })
    const path = join(dir, name)
    const pending: Staged[] = []
    let checkExisting: (() => void) | undefined

    async function reuse() {
      const existing = await read(path, limit)
      if (!existing.bytes.equals(bytes)) throw new Error()
      checkExisting = existing.check
    }

    function check() {
      if (exported) guard(op, join(op.cwd, exported))
      else op.check()
      if (!sameFile(folder, lstatSync(dir, { bigint: true })) || realpathSync.native(dir) !== dir) throw new Error()
      checkExisting?.()
    }

    // A link publishes a complete file exclusively, unlike rename which would
    // replace a destination created during the write.
    try {
      if (lstatSync(path, { throwIfNoEntry: false })) await reuse()
      else await stage(op, path, bytes, check, pending)
      if (exported) await stage(op, join(op.cwd, exported), bytes, check, pending)
      check()
      for (const item of pending) {
        if (item.stat.size !== BigInt(bytes.length) || version(inspect(item.temp, limit)) !== version(item.stat)) throw new Error()
        try { linkSync(item.temp, item.path) }
        catch (error) {
          // A concurrent request may have published this exact private copy first.
          if (item.path !== path || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          await reuse()
          check()
          removeOwn(item.temp, item.stat)
          continue
        }
        item.published = true
        unlinkSync(item.temp)
        const saved = inspect(item.path, limit)
        if (!sameFile(saved, item.stat) || saved.size !== item.stat.size || saved.mtimeNs !== item.stat.mtimeNs) throw new Error()
      }
      check()
      return { dsh_path: ['wechat', key, bucket, name].join('/'), file_path: exported }
    } catch (error) {
      for (const item of pending) {
        removeOwn(item.temp, item.stat)
        if (item.published) removeOwn(item.path, item.stat)
      }
      throw error
    }
  }

  // The workbench holds the home lock. Serialize read/modify/write across its
  // sessions, including relogins, and replace only the version we read.
  let profileTail = Promise.resolve()
  async function profile<T>(op: Operation, change: (current: unknown) => { result: T; update?: unknown }): Promise<T> {
    const previous = profileTail
    const slot = Promise.withResolvers<void>()
    profileTail = slot.promise
    const pending: Staged[] = []
    try {
      await previous
      op.check()
      await op.session.verifyIdentity?.(op.signal)
      op.check()
      const dir = privateDirectory(root, op.session.storageKey, 'profile')
      const folder = lstatSync(dir, { bigint: true })
      const path = join(dir, 'self.json')
      const saved = lstatSync(path, { throwIfNoEntry: false }) ? await read(path) : undefined
      const check = () => {
        op.check()
        if (!sameFile(folder, lstatSync(dir, { bigint: true })) || realpathSync.native(dir) !== dir) throw new Error()
        if (saved) saved.check()
        else if (lstatSync(path, { throwIfNoEntry: false })) throw new Error()
      }
      check()
      const { result, update } = change(saved && JSON.parse(saved.bytes.toString('utf8')))
      if (update !== undefined) {
        const bytes = Buffer.from(JSON.stringify(update))
        await stage(op, path, bytes, check, pending)
        const [item] = pending
        check()
        if (item.stat.size !== BigInt(bytes.length) || version(inspect(item.temp)) !== version(item.stat)) throw new Error()
        renameSync(item.temp, path)
        if (!sameFile(inspect(path), item.stat)) throw new Error()
      }
      return result
    } finally {
      slot.resolve()
      for (const item of pending) removeOwn(item.temp, item.stat)
    }
  }

  return { guard, save, profile }
}
