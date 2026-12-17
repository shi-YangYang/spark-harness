const { once } = require('node:events')
const { get } = require('node:http')
const { session } = require('electron')
const { workbenchOrigin, allowed } = require('./access.cjs')
const { serveRenderer } = require('./renderer.cjs')

// Exchange the private URL outside Chromium. Only a session cookie and the
// clean origin reach the window.
async function authenticate(login, origin, partition, signal) {
  const reply = await new Promise((resolve, reject) => {
    const headers = { 'User-Agent': partition.getUserAgent() }
    get(login, { agent: false, headers, signal }, resolve).on('error', reject)
  })
  reply.resume()
  const cookie = reply.headers['set-cookie']?.[0]?.split(';', 1)[0]
  if (reply.statusCode !== 303 || reply.headers.location !== './' || !cookie || cookie.indexOf('=') < 1) {
    throw new Error('本机工作台登录失败')
  }
  const at = cookie.indexOf('=')
  await partition.cookies.set({
    url: origin, name: cookie.slice(0, at), value: cookie.slice(at + 1),
    path: '/', httpOnly: true, sameSite: 'strict',
  })
  return cookie
}

async function connectWorkbench(login, signal) {
  const target = workbenchOrigin(login)
  const partition = session.fromPartition('persist:spark', { cache: false })
  partition.setPermissionCheckHandler(() => false)
  partition.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  partition.on('will-download', event => event.preventDefault())
  const cookie = await authenticate(login, target, partition, signal)
  signal.throwIfAborted()
  let origin = target
  if (new URL(target).port === '6666') {
    const renderer = await serveRenderer(target, cookie)
    if (signal.aborted) renderer.close()
    signal.throwIfAborted()
    signal.addEventListener('abort', renderer.close, { once: true })
    origin = renderer.origin
  }
  partition.webRequest.onBeforeRequest(({ url, resourceType }, respond) => {
    const frame = resourceType === 'mainFrame' || resourceType === 'subFrame'
    respond({ cancel: !allowed(origin, url, frame) })
  })

  return { partition, origin }
}

async function loadWorkbench(window, { origin }, fail) {
  window.on('page-title-updated', event => event.preventDefault())
  const contents = window.webContents
  const navigate = event => { if (!allowed(origin, event.url, true)) event.preventDefault() }
  contents.on('will-frame-navigate', navigate)
  contents.on('will-redirect', navigate)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('render-process-gone', fail)
  contents.on('preload-error', fail)
  contents.once('did-navigate', (_event, url, status) => {
    if (url !== origin + '/' || status !== 200) fail()
  })
  // First paint is not an activation receipt. The trusted service reports
  // login and authenticated native readiness separately over its private pipe.
  await Promise.all([once(window, 'ready-to-show'), window.loadURL(origin + '/')])
}

module.exports = { connectWorkbench, loadWorkbench }
