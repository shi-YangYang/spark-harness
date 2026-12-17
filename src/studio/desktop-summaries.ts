import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { desktopSessionSummary } from './desktop-summary-log.ts'

const budget = 16_384
const entryLimit = 1_024
const hidden = '[已隐藏敏感内容]'

/** Only the launcher's explicit OS home is valid; never fall back to the running process's home. */
async function desktopRoot(home: string | undefined) {
  if (!home || !isAbsolute(home)) return
  try {
    if (!(await lstat(home)).isDirectory()) return
    const root = join(await realpath(home), '.dsh', 'sessions')
    if (await realpath(root) === root) return root
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function directories(path: string) {
  return (await readdir(path, { withFileTypes: true }))
    .filter(entry => entry.isDirectory()).map(entry => join(path, entry.name))
}

/** Cheap, metadata-only consent gate. No session file is opened here. */
export async function hasDesktopSessions(home: string | undefined) {
  try {
    const root = await desktopRoot(home)
    return !!root && (await directories(root)).length > 0
  } catch {
    return false
  }
}

// Best effort, not a privacy guarantee: the owner still decides whether to use local summaries.
function clean(text: string) {
  return text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*/g, hidden)
    .replace(/(?:api[ _-]?key|secret|password|passwd|token|authorization|cookie|密钥|令牌|密码)["']?\s*[:=：]\s*[^\r\n]*/gi, hidden)
    .replace(/(?:\bbearer\s+|\bsk-|\bgh[pousr]_|\bgithub_pat_|\bAKIA|\beyJ[\w-]+\.)[^\s]+/gi, hidden)
    .replace(/https?:\/\/[^/\s:]+:[^/\s@]+@\S+/gi, hidden)
    .replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim()
}

export async function readDesktopSummaries(home: string | undefined, signal: AbortSignal) {
  const result = { text: '', sessions: 0, included: 0, empty: 0, unreadable: 0, truncated: 0 }
  const summaries: string[] = []
  signal.throwIfAborted()
  const root = await desktopRoot(home).catch(() => { result.unreadable++ })
  if (!root) return result
  const children = (dir: string) => directories(dir).catch(() => {
    result.unreadable++
    return []
  })
  for (const project of await children(root)) {
    signal.throwIfAborted()
    for (const session of await children(project)) {
      signal.throwIfAborted()
      try {
        const summary = await desktopSessionSummary(session, signal)
        if (summary === undefined) continue
        const text = clean(summary)
        if (!text) result.empty++
        else if (summaries.length === entryLimit) result.truncated++
        // Detach retained prefixes from potentially long source strings. One extra unit flags clipping.
        else summaries.push(Buffer.from(text.slice(0, budget + 1)).toString())
      } catch {
        signal.throwIfAborted()
        result.unreadable++
      }
      result.sessions++
    }
  }
  signal.throwIfAborted()
  // Short summaries donate their spare room. Every remaining session gets an equal share.
  result.included = summaries.length
  let left = budget
  const excerpts = summaries.sort((a, b) => a.length - b.length).map((text, index) => {
    const share = Math.floor(left / (summaries.length - index)) - 3
    if (text.length > share) {
      text = text.slice(0, share - 1).toWellFormed() + '…'
      result.truncated++
    }
    left -= text.length + 3
    return '• ' + text
  })
  result.text = excerpts.join('\n')
  return result
}
