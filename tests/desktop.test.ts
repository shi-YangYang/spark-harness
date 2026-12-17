import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, get } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { runInNewContext } from 'node:vm'

// Exercise the same access policy as the Electron main process, without starting a GUI.
const { workbenchOrigin, allowed } = createRequire(import.meta.url)('../scripts/workbench/desktop/access.cjs')
const { fitWindow, windowGeometry } = createRequire(import.meta.url)('../scripts/workbench/desktop/geometry.cjs')
const { serveRenderer } = createRequire(import.meta.url)('../scripts/workbench/desktop/renderer.cjs')

test('desktop title strip follows fullscreen only in the Mac main document', () => {
  const preload = readFileSync('scripts/workbench/desktop/preload.cjs', 'utf8')
  for (const [platform, isMainFrame] of [['darwin', true], ['darwin', false], ['win32', true], ['linux', true]] as const) {
    const ipcRenderer = new EventEmitter()
    const changes: boolean[] = []
    const root = {
      dataset: {} as Record<string, string>,
      toggleAttribute(key: string, active: boolean) {
        assert.equal(key, 'data-fullscreen')
        changes.push(active)
      },
    }
    const document = new EventTarget()
    runInNewContext(preload, { process: { platform, isMainFrame }, document, require: () => ({ ipcRenderer }) })
    Object.assign(document, { documentElement: root })
    document.dispatchEvent(new Event('readystatechange'))
    const mac = platform === 'darwin' && isMainFrame
    assert.equal(root.dataset.sparkPlatform, mac ? 'darwin' : undefined)
    assert.equal(root.dataset.platform, undefined)
    for (const active of [true, false]) ipcRenderer.emit('spark:fullscreen', {}, active)
    assert.deepEqual(changes, mac ? [true, false] : [])
  }
})

test('macOS Dock uses a cached Spark app without changing the Electron dependency', {
  skip: process.platform !== 'darwin',
}, async t => {
  const original = join(import.meta.dirname, '../node_modules/electron/dist/Electron.app/Contents')
  const binary = join(original, 'MacOS/Electron')
  if (!existsSync(binary)) return t.skip('Electron has not been downloaded')
  const root = mkdtempSync(join(tmpdir(), 'spark-dock-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'dist/web'), { recursive: true })
  copyFileSync('web/public/spark.png', join(root, 'dist/web/spark.png'))
  const plist = readFileSync(join(original, 'Info.plist'))
  const icon = readFileSync(join(original, 'Resources/electron.icns'))
  const { localMacElectron } = await import(new URL('../scripts/workbench/mac-local.mjs', import.meta.url).href)
  const launchPath = () => localMacElectron(root, binary, t.signal)
  const path = await launchPath()
  assert.ok(path.endsWith('/Spark Harness.app/Contents/MacOS/Electron'))
  const contents = dirname(dirname(path))
  const info = join(contents, 'Info.plist')
  const readKey = (key: string) => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', info], { encoding: 'utf8' }).trim()
  assert.equal(readKey('CFBundleName'), 'Spark Harness')
  assert.equal(readKey('CFBundleDisplayName'), 'Spark Harness')
  assert.equal(readKey('CFBundleIdentifier'), 'com.sparkharness.desktop.local')
  const set = join(root, 'test.iconset')
  execFileSync('/usr/bin/iconutil', ['-c', 'iconset', join(contents, 'Resources', readKey('CFBundleIconFile')), '-o', set])
  const { default: sharp } = await import('sharp')
  const pixels = await sharp(join(set, 'icon_512x512@2x.png')).ensureAlpha().raw().toBuffer()
  assert.equal(pixels[3], 0) // transparent outside the tile
  assert.equal(pixels[(140 * 1024 + 512) * 4 + 3], 255) // solid tile above the flame
  const flame = (536 * 1024 + 413) * 4
  assert.ok(pixels[flame] > 220 && pixels[flame + 2] < 100) // original warm mark
  const before = statSync(path)
  assert.equal(await launchPath(), path)
  assert.equal(statSync(path).ino, before.ino)
  assert.deepEqual(readFileSync(join(original, 'Info.plist')), plist)
  assert.deepEqual(readFileSync(join(original, 'Resources/electron.icns')), icon)
})

test('desktop restores normal bounds and maximization, but fits a remaining smaller display', t => {
  const profile = mkdtempSync(join(tmpdir(), 'spark-window-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const primary = { workArea: { x: 0, y: 32, width: 760, height: 480 } }
  const second = { workArea: { x: -1600, y: 24, width: 1600, height: 1000 } }
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => primary, getDisplayMatching: () => second })
  const bounds = { x: -1420, y: 65, width: 1100, height: 810 }
  const file = join(profile, 'window.json')
  writeFileSync(file, JSON.stringify({ ...bounds, maximized: true }))
  const geometry = windowGeometry(profile, screen)
  const card = { x: -1000, y: 274, width: 400, height: 500 }
  assert.deepEqual(geometry.options, { ...card, resizable: false, maximizable: false, fullscreenable: false })
  let current = card
  let maximized = false
  let minimum: number[] = []
  const window = Object.assign(new EventEmitter(), {
    getNormalBounds: () => current, getBounds: () => current, setBounds(next: typeof bounds) { current = next },
    isMaximized: () => maximized, isMinimized: () => false, isFullScreen: () => false,
    maximize() { maximized = true }, unmaximize() { maximized = false; window.emit('unmaximize') },
    setMinimumSize(...size: number[]) { minimum = size },
    setResizable() {}, setMaximizable() {}, setFullScreenable() {}, show() {},
  })
  geometry.show(window)
  geometry.save(window)
  geometry.setWorkspace(window, true)
  assert.deepEqual(current, bounds)
  assert.deepEqual(minimum, [900, 600])
  assert.equal(maximized, true)
  assert.doesNotThrow(() => geometry.save({
    getNormalBounds() { throw new Error('display unavailable') },
  }))
  const changed = current = { ...bounds, y: 80 }
  geometry.setWorkspace(window, false)
  assert.deepEqual(current, card)
  assert.equal(maximized, false)
  current.x -= 40
  geometry.save(window)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...changed, maximized: true })
  geometry.setWorkspace(window, true)
  assert.deepEqual(current, changed)
  assert.equal(maximized, true)
  assert.deepEqual(fitWindow({ ...bounds, x: -1000, y: -300, maximized: true }, screen), {
    bounds: { ...bounds, x: -1100, y: 24 }, minWidth: 900, minHeight: 600, maximized: true,
  })
  screen.getDisplayMatching = () => primary
  window.unmaximize()
  assert.deepEqual(current, primary.workArea)
  assert.deepEqual(minimum, [760, 480])
  geometry.setWorkspace(window, false)
  assert.deepEqual(current, { x: 180, y: 32, width: 400, height: 480 })
  window.emit('closed')
  assert.equal(screen.listenerCount('display-removed'), 0)
  assert.equal(screen.listenerCount('display-metrics-changed'), 0)
  writeFileSync(file, '{')
  assert.deepEqual(windowGeometry(profile, screen).options, {
    ...current, resizable: false, maximizable: false, fullscreenable: false,
  })
  assert.equal(fitWindow({ ...bounds, width: -1, maximized: true }, screen).maximized, false)
})

test('desktop accepts only the private loopback entry, including an assigned fallback port', () => {
  for (const port of ['6666', '41237']) {
    const origin = 'http://127.0.0.1:' + port
    assert.equal(workbenchOrigin(origin + '/?token=example_1-2'), origin)
  }
  for (const address of [
    'https://127.0.0.1:6666/', 'http://localhost:6666/', 'http://127.0.0.1:0/', 'http://127.0.0.1:65536/',
    'http://127.0.0.1:6666@outside.invalid/', 'http://127.0.0.1:6666/other', 'file:///tmp/index.html',
  ]) assert.throws(() => workbenchOrigin(address + '?token=example'))
  for (const suffix of ['', '?token=', '?token=a&token=b', '?token=a#hash']) {
    assert.throws(() => workbenchOrigin('http://127.0.0.1:6666/' + suffix))
  }
})

test('desktop confines requests to the actual listener and never navigates to a resource URL', () => {
  const origin = 'http://127.0.0.1:41237'
  assert.equal(allowed(origin, origin + '/', true), true)
  assert.equal(allowed(origin, origin + '/spark/events'), true)
  for (const url of ['ws://127.0.0.1:41237/stream', 'blob:' + origin + '/id', 'data:image/png;base64,AA==']) {
    assert.equal(allowed(origin, url), true)
    assert.equal(allowed(origin, url, true), false)
  }
  for (const url of [
    'http://127.0.0.1:6666/', 'http://127.0.0.1:6667/', 'http://user@127.0.0.1:41237/',
    'ws://127.0.0.1:41238/', 'blob:https://outside.invalid/id', 'https://outside.invalid/',
    'file:///tmp/index.html', 'javascript:void(0)', 'not a URL',
  ]) {
    assert.equal(allowed(origin, url), false)
    assert.equal(allowed(origin, url, true), false)
  }
})

async function rendererFixture(t: TestContext) {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const target = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const cookie = 'session=synthetic'
  const { origin, close } = await serveRenderer(target, cookie)
  t.after(async () => {
    close()
    await server[Symbol.asyncDispose]()
  })
  return { server, target, origin, cookie }
}

test('renderer rejects foreign requests before translating the signed-in POST to the actual host', async t => {
  const { server, target, origin, cookie } = await rendererFixture(t)
  let forwarded = 0
  server.on('request', (req, res) => {
    forwarded++
    assert.equal(req.headers.host, new URL(target).host)
    assert.equal(req.headers.origin, target)
    assert.equal(req.headers.cookie, cookie)
    assert.equal(req.headers['x-spark-client'], '1')
    assert.equal(req.url, '/spark/state?view=desktop')
    req.pipe(res)
  })
  for (const headers of [
    {}, { cookie: cookie + '-wrong' }, { cookie, host: 'outside.invalid' },
    { cookie, origin: target }, { cookie, 'sec-fetch-site': 'cross-site' },
  ]) {
    const [reply] = await once(get(origin, { headers }), 'response')
    reply.resume()
    assert.equal(reply.statusCode, 403)
  }
  assert.equal((await fetch(origin, { method: 'POST', headers: { cookie } })).status, 403)
  assert.equal(forwarded, 0)
  const result = await fetch(origin + '/spark/state?view=desktop', {
    method: 'POST', headers: { cookie, origin, 'x-spark-client': '1' }, body: '{}',
  })
  assert.equal(await result.text(), '{}')
  assert.equal(forwarded, 1)
})

test('renderer streams events and cancels upstream on disconnect', { timeout: 5000 }, async t => {
  const { server, origin, cookie } = await rendererFixture(t)
  const cancelled = Promise.withResolvers<void>()
  server.on('request', (req, res) => {
    assert.equal(req.headers.origin, undefined)
    res.once('close', cancelled.resolve)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: refresh\n\n')
  })
  const [stream] = await once(get(origin + '/spark/events', { headers: { cookie } }), 'response')
  const [chunk] = await once(stream, 'data')
  assert.equal(chunk.toString(), 'data: refresh\n\n')
  stream.destroy()
  await cancelled.promise
})

test('renderer authenticates the WebSocket upgrade and streams both ways', { timeout: 5000 }, async t => {
  const { server, target, origin, cookie } = await rendererFixture(t)
  server.on('upgrade', (req, socket) => {
    assert.equal(req.headers.origin, target)
    assert.equal(req.headers.cookie, cookie)
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
    socket.pipe(socket)
  })
  const url = origin + '/api/remote.mux'
  const headers = { origin, connection: 'Upgrade', upgrade: 'websocket' }
  const [denied] = await once(get(url, { headers }), 'response')
  denied.resume()
  assert.equal(denied.statusCode, 403)
  const [reply, socket] = await once(get(url, { headers: { ...headers, cookie } }), 'upgrade')
  assert.equal(reply.statusCode, 101)
  socket.write('duplex')
  const [echo] = await once(socket, 'data')
  assert.equal(echo.toString(), 'duplex')
  socket.destroy()
})
