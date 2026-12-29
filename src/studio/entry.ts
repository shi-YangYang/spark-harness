import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { openDatabase } from '../shared/database.ts'
import type { DesktopAccessState } from '../shared/studio.ts'
import { TeamError } from '../shared/team.ts'
import { DesktopAccess } from './desktop-access.ts'
import { json, readBody } from './http.ts'
import { openStudioHome, startNativeStudio, type StudioOptions } from './index.ts'
import { connectDevelopment, type NativeConnection } from './native-connection.ts'
import { credentials, dingTalkAttempt, empty, updateRoutes } from './routes.ts'

const source = import.meta.filename.endsWith('.ts')
const hostname = '127.0.0.1'
const secret = () => randomBytes(32).toString('base64url')
const attributes = '; HttpOnly; SameSite=Strict; Path=/'
const loginMethods = new Set(['login', 'loginMethods', 'resume', 'loginDingTalk', 'cancelDingTalk'])
const forbidden = () => new TeamError(403, 'forbidden', '请从本机工作台重新打开页面。')
const locked = () => new TeamError(401, 'locked', '请先登录。')
type DesktopView = DesktopAccessState['status'] | 'workspace'
type DesktopOptions = StudioOptions & { onView?(view: DesktopView): void }
type Backend = { access: DesktopAccess; workspace?: never } | { access?: never; workspace: NativeConnection }

function valid(req: IncomingMessage, upgrade = false) {
  const host = hostname + ':' + req.socket.localPort
  const { origin, 'sec-fetch-site': site } = req.headers
  const needsOrigin = upgrade || (req.method !== 'GET' && req.method !== 'HEAD')
  return req.socket.remoteAddress === hostname && req.headersDistinct.host?.length === 1 &&
    req.headers.host === host && /^\/(?![/\\])/.test(req.url ?? '') &&
    (!site || site === 'same-origin' || site === 'none') &&
    (!needsOrigin && origin === undefined || origin === 'http://' + host)
}

function cookie(req: IncomingMessage, key: string) {
  const name = key + '-' + req.socket.localPort + '='
  return req.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith(name))?.slice(name.length)
}

function loginAssets() {
  const root = new URL(source ? '../../dist/web/' : '../../web/', import.meta.url)
  const paths = [
    ['/', 'entry/index.html', 'text/html; charset=utf-8'],
    ['/entry/login.js', 'entry/login.js', 'text/javascript; charset=utf-8'],
    ['/entry/monitor.js', 'entry/monitor.js', 'text/javascript; charset=utf-8'],
    ['/entry/login.css', 'entry/login.css', 'text/css; charset=utf-8'],
    ['/spark.svg', 'spark.svg', 'image/svg+xml'],
  ]
  return new Map(paths.map(([url, path, type]) => [url, { type, data: readFileSync(new URL(path, root)) }]))
}

function attach(server: Server, { access, workspace }: Backend, show: (view: DesktopView) => void,
  wechatReady: Promise<boolean>) {
  const files = access && loginAssets()
  const updates = updateRoutes(access?.updates)
  let token: string | undefined = secret()
  const local = secret()
  const owner = (req: IncomingMessage) => cookie(req, 'spark-local') === local
  const authorized = (req: IncomingMessage) => access ? access.native(cookie(req, 'spark-session')) : workspace

  async function route(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (!valid(req) || !server.listening) throw forbidden()
    const { method, url } = req
    const port = req.socket.localPort
    if (method === 'GET' && token && url === '/?token=' + token) {
      token = undefined
      res.setHeader('Set-Cookie', 'spark-local-' + port + '=' + local + attributes)
      return res.writeHead(303, { Location: './' }).end()
    }
    if (!owner(req) || new URL(url!, 'http://localhost').searchParams.has('token')) throw forbidden()
    const path = url!.split('?')[0]
    const native = authorized(req)
    if (files && method === 'GET') {
      if (path === '/entry/live') {
        if (native) return native.observe(res)
        return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: locked\n\n')
      }
      const file = files.get(path)
      if (file && (!native || path.startsWith('/entry/'))) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; " +
          "style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        return res.writeHead(200, { 'Content-Type': file.type }).end(file.data)
      }
    }
    if (access && method === 'POST' && path.startsWith('/spark/')) {
      if (req.headers['x-spark-client'] !== '1') throw forbidden()
      const name = path.slice('/spark/'.length)
      const input = async () => {
        const body = await readBody(req)
        if (!server.listening || res.destroyed || native !== authorized(req) || (!native && access.active)) throw locked()
        return body
      }
      if (name === 'logout') {
        empty.parse(await input())
        res.setHeader('Set-Cookie', 'spark-session-' + port + '=' + attributes + '; Max-Age=0')
        return json(res, 200, await access.logout())
      }
      if (native && Object.hasOwn(updates, name)) {
        return json(res, 200, await updates[name as keyof typeof updates](await input()))
      }
      // Older signed hosts still implement this retired method. Do not
      // delegate it even to a previously authenticated Web Profile.
      if (name === 'rollbackUpdate') throw new TeamError(404, 'not_found', '接口不存在')
      if (!native) {
        if (name !== 'state' && !loginMethods.has(name)) throw locked()
        const data = await input()
        switch (name) {
          case 'state': {
            empty.parse(data)
            const state = await access.state()
            res.once('finish', () => { if (!access.active) show(state.status) })
            return json(res, 200, { access: state })
          }
          case 'loginMethods':
            empty.parse(data)
            return json(res, 200, await access.methods())
          case 'cancelDingTalk':
            return json(res, 200, access.cancel(dingTalkAttempt.parse(data).attempt))
          case 'resume':
          case 'login':
          case 'loginDingTalk': {
            if (name === 'resume') empty.parse(data)
            const request = name === 'resume' ? undefined
              : name === 'login' ? credentials.parse(data) : dingTalkAttempt.parse(data)
            const lifetime = new AbortController()
            res.once('close', () => lifetime.abort())
            const grant = await access.enter(request, lifetime.signal, req.headers['user-agent'] ?? '')
            res.setHeader('Set-Cookie', 'spark-session-' + port + '=' + grant + attributes)
            return json(res, 200, { ok: true })
          }
        }
      } else if (loginMethods.has(name)) {
        throw forbidden()
      }
    }
    if (!native) throw locked()
    // Only a new scan needs to wait. The desktop and the rest of the workbench can start immediately.
    if (method === 'POST' && path === '/spark/wechatStart') {
      const ready = await wechatReady
      if (res.destroyed || !server.listening || native !== authorized(req)) throw locked()
      if (!ready) throw new TeamError(503, 'wechat_error', '无法退出上次微信登录。')
    }
    // Only a successful native state response can open the full window.
    // Production additionally verifies team identity in connectNative.
    if (method === 'POST' && path === '/spark/state') {
      res.once('finish', () => {
        if (res.statusCode === 200 && native === authorized(req)) show('workspace')
      })
    }
    native.forward(req, res, path)
  }

  server.on('request', (req, res) => {
    void route(req, res).catch(error => {
      if (res.destroyed || res.headersSent) return
      if (error instanceof TeamError) json(res, error.status, { code: error.code, message: error.message })
      else if (error instanceof z.ZodError) json(res, 400, { code: 'bad_input', message: '请检查输入内容和格式。' })
      else json(res, 500, { code: 'internal', message: '工作台请求未完成。' })
    })
  })
  server.on('upgrade', (req, socket, head) => {
    const native = authorized(req)
    if (native && server.listening && valid(req, true) && owner(req) &&
        req.method === 'GET' && req.headers.upgrade?.toLowerCase() === 'websocket') {
      native.upgrade(req, socket, head)
    } else socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
  })
  return token
}

async function listen(server: Server, port: StudioOptions['port']) {
  const preferred = typeof port === 'number' ? port : port.preferred
  try {
    server.listen(preferred, hostname)
    await once(server, 'listening')
  } catch (error) {
    if (!source || typeof port === 'number' || !preferred || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
    server.listen(0, hostname)
    await once(server, 'listening')
    return preferred
  }
}

/** Compiled and installed desktops always enter through the team gate. */
export function startDesktopStudio(options: DesktopOptions) {
  return startEntry(options, 'team')
}

export async function startDevelopmentStudio(options: DesktopOptions) {
  if (!source) throw new Error('开发工作区仅支持从源码启动')
  return startEntry(options, 'development')
}

/** Both entries require the one-time local handoff and keep the native
 * credential behind the private HTTP and WebSocket proxy. */
async function startEntry({ onView, ...options }: DesktopOptions, mode: 'team' | 'development') {
  options.signal?.throwIfAborted()
  const home = resolve(options.home)
  const lock = openStudioHome(home)
  const server = createServer()
  const stopped = Promise.withResolvers<void>()
  let db: ReturnType<typeof openDatabase> | undefined
  let backend: Backend | undefined
  let closing: Promise<void> | undefined
  let view: DesktopView | undefined
  function show(next: DesktopView) {
    if (next === view || !server.listening) return
    view = next
    onView?.(next)
  }
  const abort = () => { void close() }
  const close = () => closing ??= (async () => {
    options.signal?.removeEventListener('abort', abort)
    server.close()
    server.closeAllConnections()
    try { await (backend?.access ?? backend?.workspace)?.close() }
    finally {
      db?.close()
      await lock.close()
      stopped.resolve()
    }
  })()
  try {
    if (mode === 'development') {
      const app = await startNativeStudio({ ...options, home, port: 0 })
      try {
        backend = { workspace: await connectDevelopment(app, options.signal ?? new AbortController().signal, abort) }
      } catch (error) {
        await app.close()
        throw error
      }
      void app.stopped.then(close)
    } else {
      db = openDatabase(join(home, 'studio.sqlite'))
      backend = { access: new DesktopAccess({ ...options, home }, db, show) }
    }
    const token = attach(server, backend, show, lock.wechatReady)
    const fallbackFrom = await listen(server, options.port)
    options.signal?.throwIfAborted()
    options.signal?.addEventListener('abort', abort, { once: true })
    const port = (server.address() as AddressInfo).port
    return { url: 'http://' + hostname + ':' + port + '/?token=' + token, close, stopped: stopped.promise, fallbackFrom }
  } catch (error) {
    await close()
    throw error
  }
}
