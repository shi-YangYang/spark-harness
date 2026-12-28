import { constants, lstatSync, realpathSync } from 'node:fs'
import { open, opendir } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import type { MobileAction, MobileResult } from '../shared/mobile.ts'
import { MobileFailure, reference, type MobileScope } from './mobile-access.ts'
import { publicFiles, sensitive, version, visible } from './public-files.ts'

type Files = Extract<MobileAction, { action: 'files' }>
type Preview = Extract<MobileAction, { action: 'preview' }>
type Entry = {
  root: string; path: string; kind: 'file' | 'directory' | 'attachment'; stamp: string
}

const textFile = /^(?:readme|licen[cs]e|notice|changelog)$|\.(?:txt|md|mdx|markdown|rst|csv|tsv|json|jsonl|yaml|yml|xml|html?|css|scss|less|js|jsx|ts|tsx|mjs|cjs|vue|svelte|py|java|kt|kts|go|rs|swift|cpp|c|h|hpp|cs|rb|php|sql|dart|toml|tex)$/i
const limitBytes = 256 * 1024

function missing(): never { throw new MobileFailure('not_found') }

/** Entries come only from the host's own bounded directory walk. Never join
 * a caller-supplied path. Recheck the live tree each time an ID is used. */
export function mobileFiles(home: string) {
  const allowed = publicFiles(home)
  const entries = new Map<string, Entry>()

  function inspect(root: string, path: string, directory: boolean) {
    if (!allowed(root, path)) return
    if (!directory && !textFile.test(basename(path))) return
    try {
      const stat = lstatSync(path, { bigint: true })
      if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n || stat.size > limitBytes) return
      if (realpathSync.native(path) !== path) return
      return version(stat)
    } catch { return }
  }

  function remember(channel: string, workspaceId: string, entry: Entry) {
    const { root, path, stamp, kind } = entry
    const id = reference('file', channel, workspaceId, root, path, stamp, kind)
    entries.delete(id)
    if (entries.size >= 4096) entries.delete(entries.keys().next().value!)
    entries.set(id, entry)
    return id
  }

  function lookup(scope: MobileScope, channel: string, workspaceId: string, id: string, kind: Entry['kind']) {
    const entry = entries.get(id)
    const root = scope.workspace(workspaceId).path
    if (!entry || entry.kind !== kind || root !== entry.root ||
        reference('file', channel, workspaceId, root, entry.path, entry.stamp, kind) !== id ||
        inspect(root, entry.path, kind === 'directory') !== entry.stamp) missing()
    return entry
  }

  async function list(scope: MobileScope, channel: string, input: Files): Promise<MobileResult> {
    const { workspaceId, directoryId, offset = 0, limit = 30 } = input
    const root = scope.workspace(workspaceId).path
    const start = directoryId ? lookup(scope, channel, workspaceId, directoryId, 'directory').path : root
    const until = performance.now() + 2000
    const needle = input.query?.trim().toLowerCase()
    const folders = [{ path: start, depth: 0 }]
    const found: Entry[] = []
    let visited = 0
    let incomplete = false
    scan: for (const folder of folders) {
      if (scope.workspace(workspaceId).path !== root) missing()
      const before = inspect(root, folder.path, true)
      if (!before) {
        if (folder.path === start) missing()
        continue
      }
      const dir = await opendir(folder.path).catch(() => undefined)
      if (!dir) {
        if (folder.path === start) missing()
        incomplete = true
        continue
      }
      for await (const item of dir) {
        scope.check()
        if (++visited > 4096 || performance.now() > until) {
          incomplete = true
          break scan
        }
        const directory = item.isDirectory()
        if ((!directory && !item.isFile()) || !visible(item.name)) continue
        const matches = !needle || item.name.toLowerCase().includes(needle)
        if (!directory && !matches) continue
        const path = join(folder.path, item.name)
        const stamp = inspect(root, path, directory)
        if (!stamp) continue
        if (needle && directory) {
          if (folder.depth < 6) folders.push({ path, depth: folder.depth + 1 })
          else incomplete = true
        }
        if (matches) {
          found.push({ root, path, stamp, kind: directory ? 'directory' : 'file' })
        }
      }
      if (inspect(root, folder.path, true) !== before) throw new MobileFailure('busy')
    }
    if (scope.workspace(workspaceId).path !== root) missing()
    found.sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path))
    const page = found.slice(offset, offset + limit).map(entry => {
      const { kind, path, stamp } = entry
      if (kind === 'attachment' || inspect(root, path, kind === 'directory') !== stamp) missing()
      return { id: remember(channel, workspaceId, entry), kind, path: relative(root, path).split(sep).join('/'), name: basename(path) }
    })
    return { action: 'files', workspaceId, entries: page, total: found.length, incomplete }
  }

  async function read(entry: Entry) {
    const { root, path, stamp } = entry
    if (inspect(root, path, false) !== stamp) missing()
    // O_NOFOLLOW is not available on Windows. Pin the descriptor to the
    // independently checked object on every platform, before and after IO.
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(missing)
    try {
      const stat = await file.stat({ bigint: true })
      if (version(stat) !== stamp || !stat.isFile() || stat.nlink !== 1n || inspect(root, path, false) !== stamp) missing()
      const data = Buffer.alloc(Number(stat.size))
      let cursor = 0
      while (cursor < data.length) {
        const { bytesRead } = await file.read(data, cursor, data.length - cursor, cursor)
        if (!bytesRead) missing()
        cursor += bytesRead
      }
      if (version(await file.stat({ bigint: true })) !== stamp || inspect(root, path, false) !== stamp) missing()
      let content: string
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(data) }
      catch { throw new MobileFailure('unsupported') }
      if (/[^\P{Cc}\t\r\n]/u.test(content)) throw new MobileFailure('unsupported')
      if (sensitive.test(content)) throw new MobileFailure('denied')
      return {
        path: relative(root, path).split(sep).join('/'), bytes: data.length,
        text: content.slice(0, 12000).toWellFormed(), truncated: content.length > 12000,
      }
    } finally {
      await file.close()
    }
  }

  async function preview(scope: MobileScope, channel: string, { workspaceId, fileId }: Preview): Promise<MobileResult> {
    const file = lookup(scope, channel, workspaceId, fileId, 'file')
    const value = await read(file)
    lookup(scope, channel, workspaceId, fileId, 'file')
    const attachmentId = remember(channel, workspaceId, { ...file, kind: 'attachment' })
    return { action: 'preview', workspaceId, fileId, ...value, attachmentId }
  }

  async function attachment(scope: MobileScope, channel: string, workspaceId: string, id: string) {
    const check = () => lookup(scope, channel, workspaceId, id, 'attachment')
    const { text, path, truncated } = await read(check())
    const excerpt = '［工作区文件 · ' + path + (truncated ? '（节选）' : '') + '］\n' + text
    if (/dsh-(?:session|plugin):/i.test(excerpt)) throw new MobileFailure('denied')
    return { excerpt, check }
  }

  // Used only by the desktop's correlated native read tool, never as a
  // phone path parameter. Unexplained or private operations stay on PC.
  async function explainRead(root: string, target: string) {
    const path = resolve(root, target)
    const stamp = inspect(root, path, false)
    if (!stamp || !target || target.split(/[\\/]/).includes('..')) return
    const file = await read({ root, path, stamp, kind: 'file' })
    return { path: file.path, current: () => inspect(root, path, false) === stamp }
  }
  return { list, preview, attachment, explainRead, clear: () => entries.clear() }
}
