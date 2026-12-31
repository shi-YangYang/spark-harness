import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { accessSync, constants, lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { nativeOutcome } from './commands.ts'
import { claimWechat, logoutPreviousWechat } from './lease.ts'

export type WechatRuntime = { root: string; launchDirectory: string }
type Reply = Record<string, unknown>
type Progress = { qr: (png: string) => void; scanned: () => void }
export type WechatClient = {
  directory: string
  login(seconds: number, progress: Progress): Promise<'expired' | 'succeeded'>
  status(signal: AbortSignal): Promise<Reply>
  run(args: readonly string[], signal: AbortSignal): Promise<unknown>
}

const failed = () => new Error('微信操作未完成。')
export class WechatNoReply extends Error {}
// Only the host can produce this state, never a JSON response from the bridge.
export const chatNotFound = Symbol('chatNotFound')
export const mentionPermissionDenied = Symbol('mentionPermissionDenied')
export const stickerFormatRequired = Symbol('stickerFormatRequired')

function launchFailure(code?: string) {
  return code && ['EAGAIN', 'EBUSY', 'EMFILE', 'ENFILE', 'ETXTBSY'].includes(code)
    ? new WechatNoReply() : failed()
}

function transientExit(code: number | null, diagnostic?: string) {
  if (code === 0) return false
  if (diagnostic === '') return true
  if (code !== 3 || !diagnostic) return false
  try { return JSON.parse(diagnostic)?.error?.retryable === true }
  catch { return false }
}

function deniedMention(args: string[], diagnostic?: string) {
  if (!diagnostic || !(args.includes('--mention') || args.includes('--mention-all'))) return false
  try {
    const error = JSON.parse(diagnostic.replace(/^Submission receipt: [^\r\n]+\r?\n/, ''))?.error
    return error?.retryable === false && (error.code === 'permission_denied' || error.code === 'forbidden')
  } catch { return false }
}

// Only after the acquisition job is available does wx check the output
// extension. Do not expose stderr or treat this diagnostic as a saved file.
function acquiredStickerType(diagnostic?: string) {
  if (!diagnostic) return
  try {
    const error = JSON.parse(diagnostic)?.error
    if (error?.code === 'invalid_configuration_or_input' && error.retryable === false && typeof error.message === 'string') {
      return /^output extension must match original format (image\/(?:gif|png|jpeg|webp|x-wxgf))$/.exec(error.message)?.[1]
    }
  } catch { return }
}

// Never resolve a program through a workspace, shell, PATH, or a saved wx installation.
export function installedWechat({ root, launchDirectory }: WechatRuntime) {
  if (!isAbsolute(root) || !isAbsolute(launchDirectory)) return
  const dist = join(root, 'dist')
  const plugin = join(dist, 'wechat')
  const wx = join(plugin, process.platform === 'win32' ? 'wx.exe' : 'wx')
  try {
    if (!lstatSync(dist).isDirectory() || !lstatSync(plugin).isDirectory() || !lstatSync(wx).isFile()) return
    accessSync(wx, constants.X_OK)
    return wx
  } catch { return }
}

async function loopback() {
  await using server = createServer(socket => socket.destroy())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw failed()
  return '127.0.0.1:' + address.port
}

function environment(home: string) {
  return {
    cwd: home, windowsHide: true,
    env: {
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      TMPDIR: home, TMP: home, TEMP: home, XDG_RUNTIME_DIR: home,
      XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home,
      ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }),
    },
  }
}

function closed(child: ChildProcess) {
  // Spawn failures also emit close. Never forward a process error (it includes argv).
  let error: Error | undefined
  child.on('error', (event: NodeJS.ErrnoException) => { error = child.pid ? failed() : launchFailure(event.code) })
  return new Promise<{ code: number | null; error?: Error }>(resolve =>
    child.once('close', code => resolve({ code, error })))
}

function terminate(child: ChildProcess, signal: NodeJS.Signals) {
  if (child.exitCode === null && child.signalCode === null) child.kill(signal)
}

async function command(wx: string, home: string, args: string[], signal: AbortSignal, scanned?: () => void) {
  signal.throwIfAborted()
  let child: ChildProcess
  try { child = spawn(wx, args, { ...environment(home), stdio: ['ignore', 'pipe', 'pipe'] }) }
  catch (error) { throw launchFailure((error as NodeJS.ErrnoException).code) }
  const done = closed(child)
  let force: NodeJS.Timeout | undefined
  function stop() {
    // The interactive command uses Ctrl-C to cancel its own pending login operation.
    if (scanned) {
      terminate(child, 'SIGINT')
      force = setTimeout(() => terminate(child, 'SIGKILL'), 500)
    } else terminate(child, 'SIGKILL')
  }
  signal.addEventListener('abort', stop, { once: true })
  const chunks: Buffer[] = []
  let bytes = 0
  child.stdout?.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes <= 4 * 1024 * 1024) chunks.push(chunk)
    else terminate(child, 'SIGKILL')
  })
  // wx --json can report a business error only on stderr. Never forward its diagnostics.
  let diagnostic: string | undefined = ''
  let partial = ''
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    if (!scanned) {
      if (diagnostic !== undefined) diagnostic = diagnostic.length + chunk.length <= 4096 ? diagnostic + chunk : undefined
      return
    }
    // Only this documented progress event can change the local scan prompt.
    const lines = (partial + chunk).split('\n')
    partial = lines.pop()!.slice(-4096)
    for (const line of lines) {
      let event
      try { event = JSON.parse(line) } catch { continue }
      if (event?.event === 'login.progress' && event.state === 'awaiting_approval') scanned?.()
    }
  })
  const { code, error } = await done
  clearTimeout(force)
  signal.removeEventListener('abort', stop)
  signal.throwIfAborted()
  if (error) throw error
  // Empty successful output, malformed JSON and even partial replies are not transport failures.
  if (!scanned && bytes === 0 && transientExit(code, diagnostic)) throw new WechatNoReply()
  if (bytes > 4 * 1024 * 1024) throw failed()
  if (code === 9 && bytes === 0 && diagnostic && args.length === 10 && args[5] === '--account' &&
      args[7] === 'chats' && args[8] === 'get') {
    try {
      const error = JSON.parse(diagnostic)?.error
      if (error?.code === 'not_found' && error.retryable === false) return { state: chatNotFound }
    } catch { throw failed() }
  }
  if (code === 2 && bytes === 0 && args[7] === 'stickers' && args[8] === 'download' &&
      args[10] === '--output' && basename(args[11] ?? '') === 'download' && args.includes('--idempotency-key')) {
    const contentType = acquiredStickerType(diagnostic)
    if (contentType) return { state: stickerFormatRequired, contentType }
  }
  let reply: Reply
  let output = Buffer.concat(chunks).toString()
  // wx can append a human-readable submission receipt after a send, even in JSON mode.
  if ((args[7] === 'messages' && ['send', 'forward'].includes(args[8])) ||
      (args[7] === 'stickers' && args[8] === 'send')) {
    if (code === 4 && bytes === 0 && deniedMention(args, diagnostic)) return { state: mentionPermissionDenied }
    output = output.replace(/\r?\nSubmission receipt: [^\r\n]+\r?\n?$/, '')
  }
  try { reply = JSON.parse(output) }
  catch { throw failed() }
  // A multi-remove is the only favorites command that returns a JSON array.
  // On exit 8/9 its last entry identifies where the native loop stopped.
  if (Array.isArray(reply) && args[7] === 'favorites' && args[8] === 'remove' && args.length > 10) {
    const last = reply.at(-1)?.outcome
    if (!reply.length || reply.length > args.length - 9 ||
        !(code === 0 || code === 8 && last === 'unconfirmed' || code === 9 && last === 'refused')) throw failed()
    return { items: reply }
  }
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw failed()
  if (scanned && (reply.state === 'expired' || reply.clientWaitExpired === true)) return { state: 'expired' }
  if (code === 0) return reply
  const outcome = args[5] === '--account' && nativeOutcome(args.slice(7), code, reply)
  if (!outcome) throw failed()
  return outcome
}

// The CLI publishes one complete PNG atomically. Refresh is manual; never reuse a previous file.
function readCode(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 384 * 1024) throw failed()
  const png = readFileSync(path, 'base64')
  if (!png.startsWith('iVBORw0KGgo')) throw failed()
  unlinkSync(path)
  return png
}

type Operation = { use: (client: WechatClient) => Promise<void>; lost: () => void } | { logout: string }

async function useDirectory(wx: string, home: string, signal: AbortSignal, operation: Operation) {
  const directory = join(home, 'files')
  const data = 'logout' in operation ? operation.logout : join(home, 'data')
  const token = join(home, 'token')
  const qr = join(home, 'qr.png')
  if ('use' in operation) {
    await mkdir(directory, { mode: 0o700 })
    await mkdir(data, { mode: 0o700 })
  }
  await writeFile(token, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 })
  const address = await loopback()
  signal.throwIfAborted()
  const server = spawn(wx, ['serve', '--exit-with-parent', '--listen', address, '--data-dir', data, '--token-file', token],
    { ...environment(home), stdio: 'ignore' })
  const stopped = closed(server)
  if ('lost' in operation) void stopped.then(operation.lost)
  const base = ['--json', '--server', 'http://' + address, '--token-file', token]
  const account = [...base, '--account', 'spark']
  const children = new Set<Promise<Reply>>()
  async function call(args: string[], limit: number | AbortSignal, scanned?: () => void) {
    const budget = typeof limit === 'number' ? AbortSignal.any([signal, AbortSignal.timeout(limit)]) : limit
    const task = command(wx, home, args, budget, scanned)
    children.add(task)
    try { return await task }
    finally { children.delete(task) }
  }

  let owned = false
  try {
    const deadline = Date.now() + 12_000
    for (;;) {
      const list = await call([...base, 'accounts', 'list'], 2000).catch(() => undefined)
      if (list) {
        if (!Array.isArray(list.items)) throw failed()
        if ('logout' in operation) {
          if (!list.items.length) return
          if (list.items.length !== 1 || list.items[0]?.alias !== 'spark') throw failed()
          owned = true
          return // The same finally block logs out; never start a QR flow or open the outbox.
        }
        if (list.items.length !== 0) throw failed()
        break
      }
      if (Date.now() >= deadline) throw failed()
      await delay(200, undefined, { signal })
    }
    await call([...base, 'accounts', 'create', '--alias', 'spark'], 5000)
    owned = true
    await operation.use({
      directory,
      async login(seconds, progress) {
        const poll = setInterval(() => {
          try {
            const png = readCode(qr)
            if (!png) return
            clearInterval(poll)
            progress.qr(png)
          } catch { operation.lost() }
        }, 200)
        try {
          const result = await call([...account, 'auth', 'login', '--strategy', 'qr', '--force-qr',
            '--qr-refresh', 'manual', '--timeout', String(seconds), '--qr-output', qr],
          seconds * 1000 + 1000, progress.scanned)
          if (result.state !== 'succeeded' && result.state !== 'expired') throw failed()
          return result.state
        } finally {
          clearInterval(poll)
          await rm(qr, { force: true })
        }
      },
      status: budget => call([...account, 'auth', 'status'], budget),
      run: (args, budget) => {
        const prefix = args[0] === 'calls' && args[1] === 'devices' ? base : account
        return call([...prefix, ...args], budget)
      },
    })
  } finally {
    await Promise.allSettled(children)
    // Local authority is already revoked. Remote acknowledgement is best effort,
    // bounded by the launcher's eight-second shutdown budget.
    if (owned && server.exitCode === null && server.signalCode === null) {
      await command(wx, home, [...account, 'auth', 'logout', '--wait', '8'], AbortSignal.timeout(5500)).catch(() => {})
    }
    terminate(server, 'SIGTERM')
    const force = setTimeout(() => terminate(server, 'SIGKILL'), 750)
    await stopped
    clearTimeout(force)
  }
}

async function logoutStore(root: string, home: string, signal: AbortSignal, data: string) {
  signal.throwIfAborted()
  const wx = installedWechat({ root, launchDirectory: home })
  if (!wx) throw failed()
  // Reuse only the interrupted account store, never an old token, endpoint or queue.
  const temp = await mkdtemp(join(home, '.launch-'))
  try { await useDirectory(wx, temp, signal, { logout: data }) }
  finally { await rm(temp, { recursive: true, force: true, maxRetries: 3 }) }
}

export function logoutWechatOnStartup(root: string, home: string, signal: AbortSignal) {
  return logoutPreviousWechat(home, data => logoutStore(root, home, signal, data))
}

export function logoutWechatOnHostExit({ root, launchDirectory }: WechatRuntime) {
  const home = dirname(launchDirectory)
  // Bound helper startup separately from the final logout command during desktop shutdown.
  return logoutPreviousWechat(home, data => logoutStore(root, home, AbortSignal.timeout(3000), data), launchDirectory)
}

export async function useWechat(runtime: WechatRuntime, signal: AbortSignal, lost: () => void,
  use: (client: WechatClient) => Promise<void>) {
  signal.throwIfAborted()
  const wx = installedWechat(runtime)
  if (!wx) throw failed()
  const home = await mkdtemp(join(runtime.launchDirectory, 'wechat-'))
  let release: (() => void) | undefined
  try {
    await useDirectory(wx, home, signal, {
      lost,
      async use(client) {
        release = await claimWechat(home)
        await use(client)
      },
    })
  } finally {
    try { await rm(home, { force: true, recursive: true, maxRetries: 3 }) }
    finally { release?.() }
  }
}
