import { constants } from 'node:fs'
import { open, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { constants as zstd, createZstdDecompress } from 'node:zlib'

const logLimit = 256 * 1024 * 1024
const lineLimit = 8 * 1024 * 1024
const invalid = () => new Error('无法读取桌面会话')

/** Released JSONL generations store a summary before the compaction has committed. */
function summaryReader(version: number) {
  let header = false
  let pending: { id: string; text: string } | undefined
  let latest = ''
  function read(line: string) {
    if (line.length > lineLimit) throw invalid()
    const row = JSON.parse(line)
    if (!header) {
      if (row?.type !== 'session' || row.version !== version || typeof row.id !== 'string') throw invalid()
      header = true
      return
    }
    const { type, data } = row
    if (typeof type !== 'string') throw invalid()
    if (type === 'compaction/start') pending = undefined
    if (type === 'compaction/summary') {
      const id = data?.compactionId
      if (typeof id !== 'string' || !id || !Array.isArray(data.summary)) throw invalid()
      let text = ''
      for (const block of data.summary) {
        if (block?.type === 'text' && typeof block.text === 'string') text += block.text
      }
      pending = { id, text: text.trim() }
    }
    if (type === 'compaction/end') {
      if (pending?.text && data?.compactionId === pending.id && data.error === undefined) latest = pending.text
      pending = undefined
    }
  }

  return async (chunks: AsyncIterable<Buffer>) => {
    let partial = ''
    let size = 0
    const decoder = new TextDecoder('utf-8', { fatal: true })
    for await (const chunk of chunks) {
      size += chunk.length
      if (size > logLimit) throw invalid()
      const lines = decoder.decode(chunk, { stream: true }).split('\n')
      lines[0] = partial + lines[0]
      partial = lines.pop()!
      if (partial.length > lineLimit) throw invalid()
      for (const line of lines) read(line)
    }
    partial += decoder.decode()
    if (partial) read(partial)
    if (!header) throw invalid()
    return latest
  }
}

async function readGeneration(path: string, version: number, signal: AbortSignal) {
  // The path is assembled under a canonical home. Never follow a redirected parent or leaf.
  if (await realpath(path) !== path) throw invalid()
  await using file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const info = await file.stat()
  if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > logLimit) throw invalid()
  const decode = path.endsWith('.zstd')
    ? createZstdDecompress({ params: { [zstd.ZSTD_d_windowLogMax]: 26 } })
    : new PassThrough()
  // Bound the snapshot while the desktop may be appending frames. No lease, recovery or migration.
  return await pipeline(file.createReadStream({ end: info.size - 1 }), decode, summaryReader(version), { signal })
}

/** One usable generation per session. An empty valid generation supersedes older summaries. */
export async function desktopSessionSummary(directory: string, signal: AbortSignal) {
  const candidates = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const match = /^session(?:\.v([1-9]\d*))?\.jsonl(?:\.zstd)?$/.exec(entry.name)
    if (match) candidates.push({ name: entry.name, version: Number(match[1] ?? 0) })
  }
  if (!candidates.length) return
  for (const { name, version } of candidates.sort((a, b) => b.version - a.version)) {
    signal.throwIfAborted()
    if (version > 4) continue
    try {
      return await readGeneration(join(directory, name), version, signal)
    } catch {
      // Never propagate parser errors (which may quote a line of private history).
      signal.throwIfAborted()
    }
  }
  throw invalid()
}
