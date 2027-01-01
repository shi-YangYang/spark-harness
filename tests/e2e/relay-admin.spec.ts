import { devices, expect, test as base, type Locator, type Page } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { get, type IncomingMessage, type RequestOptions, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { Accounts } from '../../src/relay/accounts.ts'
import { AdminAudit } from '../../src/relay/audit.ts'
import { RelayServer } from '../../src/relay/events.ts'
import type { createRelay } from '../../src/relay/index.ts'
import type { ReleaseDetail, ReleaseState } from '../../src/relay/releases.ts'
import { openDatabase } from '../../src/shared/database.ts'
import { UPLOAD_PART_BYTES as partSize } from '../../src/shared/upload.ts'
import { apkFixture } from '../apk-fixture.ts'
import { installerFixture, releaseFixture } from '../release-fixture.ts'
import { adminAuthorization, createAccount } from '../team-account.ts'

type Relay = { origin: string; publisher: ReturnType<typeof releaseFixture>; server: ReturnType<typeof createRelay> }
const desktop = { width: 1440, height: 900 }
const mobile = { width: 390, height: 844 }
const passwordMarker = randomBytes(16).toString('hex')
const adminPassword = ' 管理员@#:' + passwordMarker + '🔐 '
const admin = { Authorization: adminAuthorization(adminPassword) }
const macAdmin = '/v1/admin/desktop/darwin-arm64/'
const macLatest = '/v1/updates/desktop/darwin-arm64/latest'
const credentialInUrl = (url: string, encoded = admin.Authorization.slice(6)) =>
  url.includes(passwordMarker) || url.includes(encoded) || url.includes(encodeURIComponent(encoded))
const test = base.extend<{ configured: boolean; relayPassword: string; relay: Relay }>({
  configured: [true, { option: true }],
  relayPassword: [adminPassword, { option: true }],
  relay: async ({ page, configured, relayPassword }, use) => {
    const module: { createRelay: typeof createRelay } = await import(pathToFileURL(resolve('dist/src/relay/index.js')).href)
    const dir = mkdtempSync(join(tmpdir(), 'spark-admin-ui-'))
    const database = join(dir, 'relay.sqlite')
    const publisher = releaseFixture()
    if (configured) {
      // Seed an already-verified identity without contacting the enterprise provider.
      const db = openDatabase(database)
      try {
        const accounts = new Accounts(db, new AdminAudit(db), new RelayServer())
        accounts.enterpriseLogin({ corpId: 'corp-demo', unionId: 'test-member', displayName: '周予安' })
      } finally { db.close() }
    }
    const server = module.createRelay({
      database, adminPassword: relayPassword,
      ...(configured && { updatePublicKey: publisher.publicKey, publicHost: 'relay.example', dingtalkKey: randomBytes(32).toString('hex') }),
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const encoded = adminAuthorization(relayPassword).slice(6)
    const problems: string[] = []
    page.on('pageerror', err => problems.push(err.name))
    page.on('console', entry => {
      if (credentialInUrl(entry.text(), encoded)) problems.push('credential in console')
      if (/violates.*content security policy|not a valid regular expression/i.test(entry.text())) problems.push('browser policy')
    })
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin && !credentialInUrl(url.href, encoded)) return route.continue()
      problems.push('unexpected destination or credential in URL')
      return route.abort()
    })
    try {
      await page.setViewportSize(desktop)
      const response = await page.goto(origin + '/myadmin')
      expect(response?.headers()['content-security-policy']).toContain("connect-src 'self'; frame-ancestors 'none'")
      await use({ origin, publisher, server })
      expect(problems).toEqual([])
    } finally {
      await server[Symbol.asyncDispose]()
      rmSync(dir, { recursive: true, force: true })
    }
  },
})

function controls(page: Page) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const label = (name: string) => page.getByLabel(name, { exact: true })
  const dialog = page.getByRole('dialog')
  const rows = page.locator('tbody tr')
  const capture = async (name: string) => {
    // The drawer translates in from the right. Measure the settled layout.
    await expect.poll(() => page.evaluate(() => {
      const el = document.documentElement
      return el.scrollWidth <= el.clientWidth && Array.from(document.querySelectorAll('[role="dialog"], .drawer, .drawer-body'))
        .every(node => node.scrollWidth <= node.clientWidth)
    }), { message: name + ' fits the viewport' }).toBe(true)
    if (process.env.SPARK_SHOTS) await page.screenshot({
      path: join(process.env.SPARK_SHOTS, 'admin-' + name + '.png'), animations: 'disabled',
    })
  }
  const signIn = async (password = adminPassword) => {
    await label('管理员密码').fill(password)
    await label('管理员密码').press('Enter')
    await expect(page.getByRole('heading', { name: '版本管理' })).toBeVisible()
  }
  const upload = (buffer: Buffer) => label('选择更新包').setInputFiles({ name: 'spark-harness.spark', mimeType: 'application/octet-stream', buffer })
  return { button, label, rows, dialog, capture, signIn, upload }
}

async function dropFiles(target: Locator, ...files: { name: string; buffer: Buffer; directory?: boolean }[]) {
  const prevented = await target.evaluate((element, items) => {
    const dataTransfer = new DataTransfer()
    for (const item of items) {
      const file = new File([Uint8Array.from(item.bytes)], item.name, { type: 'application/octet-stream' })
      dataTransfer.items.add(file)
    }
    const original = DataTransferItem.prototype.webkitGetAsEntry
    if (items.some(item => item.directory)) {
      DataTransferItem.prototype.webkitGetAsEntry = () => ({ isDirectory: true } as FileSystemEntry)
    }
    try {
      return ['dragover', 'drop'].map(type => {
        const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer })
        element.dispatchEvent(event)
        return event.defaultPrevented
      })
    } finally { DataTransferItem.prototype.webkitGetAsEntry = original }
  }, files.map(({ name, buffer, directory }) => ({ name, bytes: Array.from(buffer), directory })))
  expect(prevented).toEqual([true, true])
}

// Hold only the relay's reply: progress must reflect a real transfer, not a resolved HTTP request.
async function verifyUpload(page: Page, relay: Relay, send: () => Promise<void>,
  { throttle, processing }: { throttle?: boolean; processing?: () => Promise<void> } = {}) {
  const resume = Promise.withResolvers<void>()
  function hold(req: IncomingMessage, res: ServerResponse) {
    if (!req.headers['x-spark-upload-id']) return
    const end = res.end
    res.end = (...args: unknown[]) => {
      void resume.promise.then(() => Reflect.apply(end, res, args))
      return res
    }
  }
  const cdp = throttle && await page.context().newCDPSession(page)
  const progress = page.getByRole('progressbar', { name: '上传进度' })
  relay.server.prependListener('request', hold)
  try {
    if (cdp) {
      await cdp.send('Network.enable')
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: 512 * 1024,
      })
    }
    await send()
    if (cdp) {
      await expect(progress).toHaveAttribute('value', /^[1-9]\d?$/)
      await expect(page.getByText(/^[1-9]\d?%$/)).toBeVisible()
      await expect(page.locator('.transfer-rate')).toContainText(/B\/s.*预计剩余/)
    }
    await expect(progress).toHaveAttribute('max', '100')
    await expect(progress).toHaveAttribute('value', '100')
    await expect(page.getByText('100%', { exact: true })).toBeVisible()
    await expect(page.getByText('上传完成，服务器正在处理…')).toBeVisible()
    await expect(page.getByText(/已发布到下载页|已发布，桌面安装包|草稿已保存/)).toHaveCount(0)
    await processing?.()
  } finally {
    resume.resolve()
    relay.server.off('request', hold)
    if (cdp) await cdp.detach()
  }
  await expect(progress).toHaveCount(0)
}

async function seedVersions({ origin, publisher }: Relay) {
  const root = origin + macAdmin
  let revision = 'none'
  for (const [version, title, notes] of [
    ['1.0.0', '桌面工作台首发', '在独立桌面应用中使用个人工作台。'],
    ['1.1.0', '好友协作', '增加团队好友与受托任务，支持查看任务记录。'],
    ['1.2.0', '桌面体验调整', '优化应用启动和窗口恢复，改进长消息阅读体验。'],
    ['1.2.1', '消息提醒修复', '修复桌面从休眠中恢复后可能错过通知的问题。'],
    ['1.3.0', '协作体验更新', '新增好友对话搜索，优化长对话加载速度与消息同步。'],
  ]) {
    const installer = installerFixture('darwin-arm64', 930000 + Number(version[2]) * 170000)
    const created = await fetch(root + 'drafts', {
      method: 'POST', body: new Uint8Array(publisher.desktop('darwin-arm64', { version, notes }, installer)),
      headers: {
        ...admin, 'If-Match': '"' + revision + '"', 'Content-Type': 'application/octet-stream',
        'X-Spark-Release-Metadata': encodeURIComponent(JSON.stringify({ title, remark: '' })),
      },
    })
    expect(created.status).toBe(201)
    const draft = await created.json() as ReleaseDetail
    const published = await fetch(root + 'drafts/' + draft.item.id + '/publish', {
      method: 'POST', headers: { ...admin, 'If-Match': '"' + draft.revision + '"' },
    })
    expect(published.ok).toBe(true)
    revision = (await published.json() as ReleaseState).revision
    if (version === '1.2.1') {
      const withdrawn = await fetch(root + 'withdraw', {
        method: 'POST', headers: { ...admin, 'If-Match': '"' + revision + '"', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: draft.item.id }),
      })
      expect(withdrawn.ok).toBe(true)
      revision = (await withdrawn.json() as ReleaseState).revision
    }
  }
}

test('relay entry: admin sign-in at /myadmin and public downloads from the root', async ({ page, relay }) => {
  await expect(page).toHaveURL(relay.origin + '/myadmin')
  await expect(page.locator('form input')).toHaveCount(1)
  const field = page.getByLabel('管理员密码', { exact: true })
  await expect(field).toHaveAttribute('type', 'password')
  await field.fill('🔐'.repeat(257))
  await field.press('Enter')
  await expect(page.getByRole('alert')).toContainText('管理员密码错误')
  await expect(field).toHaveValue('')
  const login = page.waitForRequest(relay.origin + '/v1/admin/bundle')
  await controls(page).signIn()
  const request = await login
  expect((await request.headerValue('authorization')) === admin.Authorization).toBe(true)
  expect(await request.headerValue('cookie')).toBeNull()
  expect(request.postData()).toBeNull()
  const downloads = page.waitForRequest(relay.origin + '/v1/downloads')
  await page.goto(relay.origin + '/')
  await expect(page).toHaveURL(relay.origin + '/download/')
  await expect(page.getByRole('heading', { name: '下载 Spark Harness' })).toBeVisible()
  expect(await (await downloads).headerValue('authorization')).toBeNull()
})

test.describe('long administrator password', () => {
  // More than 128 KiB of UTF-8, beyond a single spread call and the default HTTP header budget.
  test.use({ relayPassword: adminPassword + '🔐'.repeat(32_768) + '1' })
  test('relay entry: sends the entire password without truncating or re-encoding it', async ({ page, relay, relayPassword }) => {
    const login = page.waitForRequest(relay.origin + '/v1/admin/bundle')
    await controls(page).signIn(relayPassword)
    expect((await (await login).headerValue('authorization')) === adminAuthorization(relayPassword)).toBe(true)
  })
})

test('relay admin: official subscription is write-only, versioned and audited on narrow screens', async ({ page, relay }) => {
  const { signIn, button, label, rows, capture } = controls(page)
  await signIn()
  await button('spark订阅').click()
  const field = label('OpenCode Go API Key')
  const first = randomBytes(24).toString('hex')
  const next = randomBytes(24).toString('hex')
  await expect(page.getByText('未配置', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'deepseek-v4.1-flash' })).toBeVisible()
  await expect(field).toHaveAttribute('type', 'password')
  await expect(button('保存密钥')).toBeDisabled()
  await field.fill(first)
  await button('保存密钥').click()
  await expect(page.getByText('已配置', { exact: true })).toBeVisible()
  await expect(field).toHaveValue('')
  await page.setViewportSize({ width: 320, height: 640 })
  await capture('official-compact')
  const nav = page.getByRole('navigation', { name: '管理控制台' })
  await expect(nav.getByRole('button')).toHaveCount(5)
  expect(await nav.evaluate(el => el.scrollWidth <= el.clientWidth &&
    Array.from(el.querySelectorAll('button')).every(button => button.scrollWidth <= button.clientWidth))).toBe(true)

  const url = relay.origin + '/v1/admin/official'
  const current = await fetch(url, { headers: admin })
  expect(await current.text()).not.toContain(first)
  const replaced = await fetch(url, { method: 'PUT', body: JSON.stringify({ key: randomBytes(24).toString('hex') }),
    headers: { ...admin, 'if-match': current.headers.get('etag')!, 'content-type': 'application/json' } })
  expect(replaced.status).toBe(200)
  await field.fill(next)
  await button('更换密钥').click()
  await button('确认更换').click()
  await expect(page.getByRole('alert')).toContainText('spark订阅已变化')
  await expect(field).toHaveValue('')
  await expect(field).toBeDisabled()
  await button('重新加载').click()
  await field.fill(next)
  await button('更换密钥').click()
  await button('确认更换').click()
  await expect(page.getByRole('status')).toContainText('密钥已更换')
  await expect(field).toHaveValue('')
  expect(await page.content()).not.toContain(first)
  expect(await page.content()).not.toContain(next)
  await button('操作记录').click()
  await label('操作类别').selectOption('official')
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText('更换密钥')
  await expect(rows.last()).toContainText('配置密钥')
  await expect(rows.first()).toContainText('OpenCode Go')
})

test('relay entry: only scripts and styles negotiate gzip and revalidate the selected bytes', async ({ relay }) => {
  // Unlike fetch, node:http neither advertises gzip by default nor decodes the wire bytes.
  const read = async (path: string, options: RequestOptions = {}) => {
    const [res] = await once(get(relay.origin + path, options), 'response') as [IncomingMessage]
    return { status: res.statusCode, headers: res.headers, body: await buffer(res) }
  }
  for (const path of ['/download/download.js', '/download/download.css', '/myadmin/admin.js', '/myadmin/admin.css']) {
    const raw = await read(path)
    const gzip = await read(path, { headers: { 'Accept-Encoding': 'br, GZip;q=0.8' } })
    for (const response of [raw, gzip]) {
      expect(response.status).toBe(200)
      expect(response.headers['cache-control']).toBe('no-cache')
      expect(response.headers.vary).toBe('Accept-Encoding')
      expect(response.headers['content-length']).toBe(String(response.body.length))
      expect(response.headers.etag).toBeTruthy()
      expect(response.headers['x-content-type-options']).toBe('nosniff')
    }
    expect(raw.headers['content-encoding']).toBeUndefined()
    expect(raw.body.equals(readFileSync(join('dist/admin', basename(path))))).toBe(true)
    expect(gzip.headers['content-encoding']).toBe('gzip')
    expect(gzip.body.length).toBeLessThan(raw.body.length)
    expect(gunzipSync(gzip.body).equals(raw.body)).toBe(true)
    expect(gzip.headers.etag).not.toBe(raw.headers.etag)

    const head = await read(path, { method: 'HEAD', headers: { 'Accept-Encoding': 'gzip' } })
    expect(head.status).toBe(200)
    expect(head.headers.etag).toBe(gzip.headers.etag)
    expect(head.headers['content-length']).toBe(gzip.headers['content-length'])
    expect(head.body).toHaveLength(0)
    const again = await read(path, { headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': '"old", W/' + gzip.headers.etag } })
    expect(again.status).toBe(304)
    expect(again.headers.etag).toBe(gzip.headers.etag)
    expect(again.headers.vary).toBe('Accept-Encoding')
    expect(again.body).toHaveLength(0)
    const quoted = await read(path, { headers: { 'If-None-Match': '"old,*,rev"' } })
    expect(quoted.status).toBe(200)
    expect(quoted.body.equals(raw.body)).toBe(true)
    const wildcard = await read(path, { headers: { 'If-None-Match': '*' } })
    expect(wildcard.status).toBe(304)
    expect(wildcard.body).toHaveLength(0)
    const fallback = await read(path, { headers: { 'Accept-Encoding': 'gzip;q=0, *;q=1', 'If-None-Match': gzip.headers.etag } })
    expect(fallback.status).toBe(200)
    expect(fallback.headers.etag).toBe(raw.headers.etag)
    expect(fallback.body.equals(raw.body)).toBe(true)
  }
  for (const path of ['/download/', '/myadmin', '/myadmin/spark.svg', '/v1/downloads']) {
    const response = await read(path, { headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': '*' } })
    expect(response.status).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.headers['content-encoding']).toBeUndefined()
  }
})

test('relay admin: one drop routes by type and only the latest valid preview can publish', async ({ page, relay }) => {
  const { signIn, button, label, capture } = controls(page)
  const installers = page.getByRole('region', { name: '新版本安装包' })
  const updates = page.getByRole('region', { name: '在线更新' })
  const publishInstaller = button('确认发布安装包')
  const publishUpdate = button('确认发布')
  const alert = page.getByRole('alert')
  const installer = { name: 'Spark-Harness-1.1.0-win32-x64.exe', buffer: installerFixture('win32-x64') }
  const bundle = { name: 'Spark.spark', buffer: relay.publisher.bundle({ version: '1.0.0', notes: '改进工作台' }) }
  const writes: string[] = []
  page.on('request', request => {
    if (request.method() !== 'GET') writes.push(new URL(request.url()).pathname.replace(/\/uploads\/[a-f0-9-]{36}\//, '/parts/'))
  })
  await signIn()
  await dropFiles(updates, installer)
  await expect(installers).toContainText('Windows x64 · 1.1.0')
  await expect(publishInstaller).toBeEnabled()
  await expect(publishUpdate).toHaveCount(0)
  await dropFiles(label('选择安装包'), installer, bundle)
  await expect(alert).toContainText('只选择一个文件')
  await expect(publishInstaller).toHaveCount(0)
  await expect(publishUpdate).toHaveCount(0)
  await dropFiles(installers, bundle)
  await expect(updates).toContainText('改进工作台')
  await expect(publishUpdate).toBeEnabled()
  await dropFiles(updates, { ...installer, directory: true })
  await expect(alert).toContainText('文件夹')
  await expect(publishInstaller).toHaveCount(0)
  await expect(publishUpdate).toHaveCount(0)
  await dropFiles(installers, installer)
  await expect(publishInstaller).toBeEnabled()
  await label('选择更新包').setInputFiles({ name: 'broken.spark', mimeType: 'application/octet-stream', buffer: Buffer.alloc(0) })
  await expect(alert).toContainText('无法读取')
  await expect(publishInstaller).toHaveCount(0)
  await dropFiles(installers, installer)
  await expect(publishInstaller).toBeEnabled()
  await dropFiles(updates, { name: 'notes.txt', buffer: Buffer.from('text') })
  await expect(alert).toContainText('.spark')
  await expect(publishInstaller).toHaveCount(0)

  // Hold the first header read until a different file has already been selected.
  const finishRead = await page.evaluateHandle(() => {
    const original = Blob.prototype.arrayBuffer
    const gate = Promise.withResolvers<void>()
    const read = Promise.withResolvers<void>()
    Blob.prototype.arrayBuffer = async function () {
      Blob.prototype.arrayBuffer = original
      const bytes = await original.call(this)
      await gate.promise
      read.resolve()
      return bytes
    }
    return async () => {
      gate.resolve()
      await read.promise
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
  })
  await dropFiles(updates, bundle)
  await expect(page.getByRole('status')).toContainText('正在读取文件')
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await dropFiles(updates, installer)
  await expect(publishInstaller).toBeEnabled()
  await finishRead.evaluate(resume => resume())
  await finishRead.dispose()
  await expect(publishInstaller).toBeEnabled()
  await expect(publishUpdate).toHaveCount(0)
  await button('刷新').click()
  await expect(label('选择安装包')).toBeEnabled()
  await expect(publishInstaller).toHaveCount(0)
  await dropFiles(updates, bundle)
  await expect(publishUpdate).toBeEnabled()
  await button('账号管理').click()
  await dropFiles(page.getByRole('region', { name: '成员账号' }), installer)
  await button('版本管理').click()
  await expect(label('选择安装包')).toBeEnabled()
  await expect(publishInstaller).toHaveCount(0)
  await expect(publishUpdate).toHaveCount(0)

  await page.setViewportSize({ width: 320, height: 640 })
  await dropFiles(label('选择更新包'), installer)
  await expect(publishInstaller).toBeEnabled()
  await capture('direct-drop-compact')
  expect(writes).toEqual([])
  await verifyUpload(page, relay, () => publishInstaller.press('Enter'), { processing: () => capture('upload-compact') })
  const link = installers.getByRole('link', { name: '下载 Windows x64 安装包' })
  await expect(link).toHaveAttribute('download', installer.name)
  await dropFiles(label('选择安装包'), bundle)
  await expect(updates).toContainText('保留下载页上较新的版本')
  await expect(publishInstaller).toHaveCount(0)
  const directWrites = ['/v1/admin/uploads', '/v1/admin/parts/0', '/v1/admin/installers/win32-x64/1.1.0']
  expect(writes).toEqual(directWrites)
  await publishUpdate.click()
  await expect(page.getByRole('status')).toContainText('在线更新已发布，下载页保留了较新的桌面安装包')
  await expect(updates).not.toContainText('当前版本')
  expect((await (await fetch(relay.origin + macLatest)).json()).version).toBe('1.0.0')
  await expect(link).toHaveAttribute('download', installer.name)
  expect(writes).toEqual([...directWrites, '/v1/admin/uploads', '/v1/admin/parts/0', '/v1/admin/bundle'])
})

test('relay admin: one confirmed bundle publishes online updates and both installer downloads', async ({ page, relay }) => {
  const { signIn, button, label, upload, capture, dialog } = controls(page)
  const { origin, publisher } = relay
  const installers = page.getByRole('region', { name: '新版本安装包' })
  const updates = page.getByRole('region', { name: '在线更新' })
  const confirm = button('确认发布')
  const version = '1.3.7'
  const notes = '修复登录问题。\n' + '改善消息同步体验。'.repeat(12)
  const bundle = publisher.bundle({ version, notes })
  let posts = 0
  page.on('request', req => {
    if (req.url() === origin + '/v1/admin/bundle' && req.method() === 'POST') posts++
  })
  await signIn()
  await expect(page.getByRole('heading', { name: '版本管理', exact: true })).toBeFocused()
  await expect(installers.getByText('暂无安装包')).toHaveCount(3)
  await expect(page.getByRole('group', { name: '更新通道' })).toHaveCount(0)
  await expect(page.locator('input')).toHaveCount(2)
  await expect(label('选择安装包')).toHaveAttribute('accept', '.dmg,.exe,.apk')
  await expect(page.getByRole('link', { name: '打开下载页' })).toHaveAttribute('href', '/download/')
  await expect(confirm).toHaveCount(0)
  await capture('bundle')
  const mixed = Buffer.from(bundle.toString('latin1').replace('"macos":', '"workbench":null,"macos":'), 'latin1')
  for (const old of [publisher.pack(), publisher.legacyBundle(), mixed]) {
    await upload(old)
    await expect(page.getByRole('alert')).toContainText('新版合并 .spark')
    await expect(page.getByRole('alert')).toBeFocused()
    await expect(confirm).toHaveCount(0)
  }
  await upload(bundle.subarray(0, -1))
  await expect(page.getByRole('alert')).toContainText('无法读取')
  await expect(confirm).toHaveCount(0)
  await upload(bundle)
  await expect(updates).toContainText(version)
  await expect(updates).toContainText(notes)
  await expect(updates).toContainText('待发布')
  await expect(updates).toContainText('macOS 和 Windows')
  await expect(updates).not.toContainText('工作台')
  await button('移除').click()
  await expect(label('选择更新包')).toBeFocused()
  await expect(confirm).toHaveCount(0)
  await page.setViewportSize(mobile)
  await upload(bundle)
  await expect(confirm).toBeEnabled()
  await capture('bundle-preview-mobile')
  expect(posts).toBe(0)
  expect((await fetch(origin + '/v1/updates/latest')).status).toBe(204)
  await verifyUpload(page, relay, () => confirm.click(), { processing: async () => {
    await expect(confirm).toBeDisabled()
    await expect(button('历史版本管理')).toBeDisabled()
    await expect(label('选择更新包')).toBeDisabled()
    await expect(label('选择安装包')).toBeDisabled()
    await dropFiles(installers, { name: 'Spark-Harness-1.4.0-android.apk', buffer: apkFixture() })
    await expect(confirm).toBeDisabled()
    await expect(button('确认发布安装包')).toHaveCount(0)
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
  } })
  await expect(updates).toContainText('当前版本 ' + version)
  await expect(confirm).toHaveCount(0)
  await expect(installers.getByRole('link')).toHaveCount(2)
  expect(posts).toBe(1)
  expect((await fetch(origin + '/v1/updates/latest')).status).toBe(204)
  for (const [platform, target] of [['macOS Apple Silicon', 'darwin-arm64'], ['Windows x64', 'win32-x64']] as const) {
    expect(await (await fetch(origin + '/v1/updates/desktop/' + target + '/latest')).json())
      .toMatchObject({ version, notes, target, format: 2 })
    const link = installers.getByRole('link', { name: '下载 ' + platform + ' 安装包' })
    const path = await link.getAttribute('href')
    expect(path).toMatch(new RegExp('^/v1/updates/desktop/' + target + '/packages/[a-f0-9]{64}$'))
    await expect(link).toHaveAttribute('download', 'Spark-Harness-' + version + '-' + target +
      (target === 'darwin-arm64' ? '.dmg' : '.exe'))
    const response = await fetch(origin + path)
    expect(response.status).toBe(200)
    expect(Buffer.from(await response.arrayBuffer()).equals(installerFixture(target))).toBe(true)
  }
  await expect(installers.getByText(version + ' · 2.0 KB', { exact: true })).toHaveCount(2)
  await capture('bundle-published-mobile')
  await button('历史版本管理').click()
  await expect(page.getByRole('heading', { name: '历史版本管理' })).toBeFocused()
  await button('macOS').click()
  await button('查看详情').click()
  await button('撤回版本').click()
  await button('确认撤回').click()
  await expect(page.getByRole('region', { name: '当前分发' })).toContainText('暂无分发')
  await button('返回版本管理').click()
  await expect(installers.getByRole('link')).toHaveCount(1)
  await expect(installers.getByRole('link')).toHaveAccessibleName(/Windows/)
  await expect(updates).not.toContainText('当前版本')
  await upload(bundle)
  await expect(page.getByRole('alert')).toContainText('版本号须高于 ' + version)
  await expect(confirm).toHaveCount(0)
})

// Android WebView can support fetch cancellation without the newer static signal methods.
async function olderWebView(page: Page) {
  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 1000))
  await page.addInitScript(() => {
    Object.defineProperties(AbortSignal, { any: { value: undefined }, timeout: { value: undefined } })
  })
}

test('relay admin: slow WebView upload outlasts 30 minutes and checks a lost final reply without repeating it', async ({ page, relay }) => {
  const { signIn, button, upload, capture } = controls(page)
  await olderWebView(page)
  // Replay one minute of progress at a time, then send the original part to the real relay.
  await page.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.send = function (body) {
      if (!(body instanceof Blob)) return send.call(this, body)
      let steps = 0
      const next = () => this.upload.dispatchEvent(new ProgressEvent('progress', {
        loaded: Math.floor(++steps * body.size / 33), total: body.size, lengthComputable: true,
      }))
      next()
      const timer = window.setInterval(() => {
        next()
        if (steps === 32) {
          window.clearInterval(timer)
          send.call(this, body)
        }
      }, 60_000)
    }
  })
  await page.reload()
  await signIn()
  await page.setViewportSize({ width: 320, height: 640 })
  await upload(relay.publisher.bundle())
  const commits: string[] = []
  const checks: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'GET' && path.startsWith('/v1/admin/uploads/')) checks.push(path.split('/').pop()!)
  })
  await page.route(relay.origin + '/v1/admin/bundle', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    commits.push(route.request().headers()['x-spark-upload-id'])
    const response = await route.fetch()
    expect(response.status()).toBe(201)
    await route.fulfill({ status: 504, json: { message: '未收到回执' } })
  })
  await button('确认发布').click()
  const progress = page.getByRole('progressbar', { name: '上传进度' })
  await expect(progress).toHaveAttribute('value', /^[1-9]$/)
  for (let i = 0; i < 30; i++) await page.clock.fastForward(60_000)
  await expect(progress).toHaveAttribute('value', /^9\d$/)
  await expect(page.locator('.transfer-rate')).toContainText(/B\/s.*预计剩余/)
  await expect(button('取消上传')).toBeEnabled()
  expect(commits).toEqual([])
  await page.clock.fastForward(60_000)
  await page.clock.resume()
  await expect(page.getByText('当前版本 0.2.0')).toBeVisible()
  expect(commits).toHaveLength(1)
  expect(checks).toEqual(commits)
  await expect(progress).toHaveCount(0)
  await capture('upload-recovered')
})

test('relay admin: lost chunk acknowledgement and refresh resume only the missing bytes', async ({ page, relay }) => {
  const { signIn, button, upload } = controls(page)
  const { desktop, joinBundle } = relay.publisher
  const file = joinBundle(
    desktop('darwin-arm64', {}, installerFixture('darwin-arm64', partSize + 1024)),
    desktop('win32-x64'),
  )
  await olderWebView(page)
  await page.reload()
  await signIn()
  const parts: string[] = []
  const checks: string[] = []
  const commits: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'GET' && path.startsWith('/v1/admin/uploads/')) checks.push(path)
    if (request.method() === 'POST' && path === '/v1/admin/bundle') commits.push(request.headers()['x-spark-upload-id'])
  })
  await page.route(url => /^\/v1\/admin\/uploads\/[^/]+\/\d+$/.test(url.pathname), async route => {
    parts.push(new URL(route.request().url()).pathname)
    if (parts.length === 1) {
      expect((await route.fetch()).status()).toBe(200)
      return route.fulfill({ status: 504, json: {} })
    }
    if (parts.length === 2) return route.abort('internetdisconnected')
    return route.continue()
  })
  await upload(file)
  await button('确认发布').click()
  await expect(page.getByText('正在重新连接…')).toBeVisible()
  await page.clock.fastForward(750)
  await expect.poll(() => parts.length).toBe(2)
  const id = parts[0].split('/').at(-2)!
  const session = '/v1/admin/uploads/' + id
  expect(parts).toEqual([session + '/0', session + '/' + partSize])
  expect(checks).toEqual([session])
  expect(commits).toEqual([])
  await page.reload()
  await page.clock.resume()
  await signIn()
  await upload(file)
  await button('确认发布').click()
  await expect(page.getByText('当前版本 0.2.0')).toBeVisible()
  expect(parts).toEqual([session + '/0', session + '/' + partSize, session + '/' + partSize])
  expect(commits).toEqual([id])
})

test('relay admin: stalled chunks stop after bounded retries and never issue a publish', async ({ page, relay }) => {
  const { signIn, button, upload } = controls(page)
  await olderWebView(page)
  await page.reload()
  await signIn()
  await upload(relay.publisher.bundle())
  let parts = 0
  let commits = 0
  const release = Promise.withResolvers<void>()
  page.on('request', request => {
    if (request.method() === 'POST' && request.url() === relay.origin + '/v1/admin/bundle') commits++
  })
  await page.route(url => url.pathname.startsWith('/v1/admin/uploads/') && url.pathname.endsWith('/0'), async route => {
    if (++parts === 1) await release.promise
    await route.abort('internetdisconnected')
  })
  try {
    await button('确认发布').click()
    await expect.poll(() => parts).toBe(1)
    await page.clock.fastForward(90_000)
    await expect(page.getByText('正在重新连接…')).toBeVisible()
    for (let i = 1; i <= 6; i++) {
      await page.clock.fastForward(20_000)
      await expect.poll(() => parts).toBe(i + 1)
      if (i < 6) await expect(page.getByText('正在重新连接…')).toBeVisible()
    }
    await expect(page.getByRole('alert')).toContainText('重新选择同一文件续传')
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    await expect(button('确认发布')).toHaveCount(0)
    expect(commits).toBe(0)
  } finally { release.resolve() }
  await page.clock.resume()
  await button('重新加载').click()
  await expect(button('刷新')).toBeEnabled()
})

test('relay admin: corrupt payload, stale revision, cancelled upload and rejected credentials never silently retry', async ({ page, relay }) => {
  const { signIn, button, label, upload } = controls(page)
  const { origin, publisher } = relay
  const api = origin + '/v1/admin/bundle'
  const alert = page.getByRole('alert')
  const confirm = button('确认发布')
  await signIn()
  const damaged = publisher.bundle()
  damaged[damaged.length - 1] ^= 1
  await upload(damaged)
  await confirm.click()
  await expect(alert).toContainText('校验失败')
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await expect(confirm).toHaveCount(0)
  await expect(page.getByRole('region', { name: '新版本安装包' }).getByRole('link')).toHaveCount(0)
  const next = publisher.bundle({ version: '1.0.1' })
  await upload(next)
  await expect(alert).toHaveCount(0)
  const { revision } = await (await fetch(api, { headers: admin })).json()
  const other = await fetch(api, {
    method: 'POST', body: new Uint8Array(publisher.bundle({ version: '1.0.0' })),
    headers: { ...admin, 'If-Match': '"' + revision + '"', 'Content-Type': 'application/octet-stream' },
  })
  expect(other.status).toBe(201)
  await confirm.click()
  await expect(alert).toContainText('版本列表已变化')
  await dropFiles(page.locator('main'), { name: 'retry.spark', buffer: next })
  await expect(alert).toContainText('版本列表已变化')
  await expect(confirm).toHaveCount(0)
  await button('重新加载').click()
  await expect(page.getByText('当前版本 1.0.0')).toBeVisible()
  await upload(next)
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<void>()
  await page.route(url => url.pathname.startsWith('/v1/admin/uploads/') && url.pathname.endsWith('/0'), async route => {
    started.resolve()
    await pending.promise
    await route.abort()
  }, { times: 1 })
  try {
    await confirm.click()
    await started.promise
    await button('取消上传').click()
    await expect(alert).toContainText('已停止上传')
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    await expect(confirm).toHaveCount(0)
  } finally { pending.resolve() }
  await button('重新加载').click()
  await expect(page.getByText('当前版本 1.0.0')).toBeVisible()
  await page.route(api, route => route.fulfill({
    status: 503, json: { message: '发布结果未确认，请重新加载后核对' },
  }), { times: 1 })
  await upload(next)
  await confirm.click()
  await expect(alert).toContainText('发布结果未确认')
  await expect(confirm).toHaveCount(0)
  await expect(label('选择更新包')).toHaveCount(0)
  await button('重新加载').click()
  await expect(page.getByText('当前版本 1.0.0')).toBeVisible()
  await page.route(api, route => route.continue({
    headers: { ...route.request().headers(), authorization: adminAuthorization('wrong-password') },
  }))
  await upload(next)
  await confirm.click()
  await expect(label('管理员密码')).toHaveValue('')
  await expect(alert).toContainText('重新登录')
  expect((await (await fetch(origin + macLatest)).json()).version).toBe('1.0.0')
})

test('relay admin: desktop channels keep drafts, filters, current versions and withdrawals separate', async ({ page, relay }) => {
  const { signIn, button, label, rows, dialog, upload, capture } = controls(page)
  const current = page.getByRole('region', { name: '当前分发' })
  const { publisher, origin } = relay
  const mac = publisher.desktop('darwin-arm64', { notes: '升级 Mac 内核和工作台' })
  const win = publisher.desktop('win32-x64', { notes: '更新 Windows 桌面' })
  await signIn()
  await button('历史版本管理').click()
  await button('macOS').click()
  await button('新建版本').click()
  await expect(dialog).toContainText('Apple Silicon')
  await upload(publisher.pack())
  await expect(dialog.getByRole('alert')).toContainText('macOS 单平台')
  await expect(button('保存草稿')).toBeDisabled()
  await upload(win)
  await expect(dialog.getByRole('alert')).toContainText('切换到「Windows」')
  await expect(button('保存草稿')).toBeDisabled()
  await upload(mac)
  await expect(dialog).toContainText('升级 Mac 内核')
  await expect(dialog).toContainText('待保存')
  const macFile = { name: 'mac.spark', buffer: mac }
  await dropFiles(label('选择更新包'), macFile, { name: 'win.spark', buffer: win })
  await expect(dialog.getByRole('alert')).toContainText('只选择一个文件')
  await expect(button('保存草稿')).toBeDisabled()
  await dropFiles(label('选择更新包'), macFile)
  await expect(dialog).toContainText('待保存')
  await capture('desktop-preview')
  await button('保存草稿').click()
  await expect(dialog).toContainText('草稿已保存')
  await expect(dialog).not.toContainText('运行时指纹')
  await button('关闭').click()
  await label('版本状态').selectOption('draft')
  await expect(rows).toHaveCount(1)
  await button('Windows').click()
  await expect(label('版本状态')).toHaveValue('all')
  await expect(page.getByText('还没有版本记录')).toBeVisible()
  await button('新建版本').click()
  await upload(win)
  await button('保存草稿').click()
  await button('发布版本').click()
  await expect(page.getByRole('alertdialog')).toContainText('Windows')
  await button('确认发布').click()
  await expect(current).toContainText('更新 Windows 桌面')
  await button('macOS').click()
  await expect(label('版本状态')).toHaveValue('draft')
  await expect(current).toContainText('暂无分发')
  await button('查看 0.2.0 详情').click()
  await button('发布版本').click()
  await button('确认发布').click()
  await expect(current).toContainText('升级 Mac 内核')
  await capture('desktop-published')
  await page.setViewportSize(mobile)
  await capture('desktop-mobile')
  await button('查看详情').click()
  await button('撤回版本').click()
  await button('确认撤回').click()
  await expect(current).toContainText('暂无分发')
  await button('Windows').click()
  await expect(current).toContainText('更新 Windows 桌面')
  await expect(page.getByRole('group', { name: '更新通道' }).getByRole('button')).toHaveCount(2)
  await expect(button('工作台')).toHaveCount(0)
  await button('操作记录').click()
  await expect(rows.first()).toContainText('macOS')
  await expect(rows.filter({ hasText: 'Windows' })).toHaveCount(2)
  for (const [target, status] of [['darwin-arm64', 204], ['win32-x64', 200]] as const) {
    expect((await fetch(origin + '/v1/updates/desktop/' + target + '/latest')).status).toBe(status)
  }
})

test('relay admin: signed drafts, stale edits, replacement, publish, withdraw, delete and audit pages', async ({ page, relay }) => {
  const { button, label, rows, dialog, capture, signIn, upload } = controls(page)
  const { origin, publisher } = relay
  const versions = origin + macAdmin + 'releases'
  const latest = () => fetch(origin + macLatest)
  const version = '1.4.0'
  const installer = installerFixture('darwin-arm64', 1550000)
  const notes = '新增企业登录，优化团队成员的登录体验。'
  const revised = '支持钉钉企业登录，提升网络恢复后的消息同步速度。'
  const title = '企业登录与消息同步'
  const detail = button('查看 1.4.0 详情')
  const remark = dialog.getByRole('textbox', { name: '内部备注', exact: true })
  await expect(label('管理员密码')).toBeFocused()
  await capture('sign-in')
  await label('管理员密码').fill('invalid-password')
  await button('登录控制台').click()
  await expect(page.getByRole('alert')).toContainText('管理员密码错误')
  await expect(label('管理员密码')).toHaveValue('')
  await signIn()
  await button('历史版本管理').click()
  await expect(page.getByText('还没有版本记录')).toBeVisible()
  await capture('empty')
  await seedVersions(relay)
  await button('刷新').click()
  await expect(rows).toHaveCount(5)
  await button('新建版本').click()
  await expect(dialog).toBeVisible()
  await capture('new')
  await upload(Buffer.from('malformed'))
  await expect(dialog.getByRole('alert')).toContainText('无法读取')
  await expect(button('保存草稿')).toBeDisabled()
  await upload(publisher.desktop('darwin-arm64', { version, notes, sha256: 'f'.repeat(64) }))
  await button('保存草稿').click()
  await expect(dialog.getByRole('alert')).toContainText('校验失败')
  await upload(publisher.desktop('darwin-arm64', { version, notes }, installer))
  await label('内部标题').fill('企业登录')
  await remark.fill('仅供内部验收，不对成员展示。')
  await verifyUpload(page, relay, () => button('保存草稿').click(), { throttle: true })
  await expect(dialog).toContainText('草稿已保存')
  expect((await (await latest()).json()).version).toBe('1.3.0')
  await button('编辑').click()
  await label('内部标题').fill(title)
  await button('保存更改').click()
  await expect(dialog).toContainText('管理信息已更新')
  await expect(dialog).toContainText(title)
  await button('编辑').click()
  await remark.fill('陈旧输入')
  const state = await (await fetch(versions, { headers: admin })).json() as ReleaseState
  const draft = state.items.find(item => item.version === version)!
  const other = await fetch(origin + macAdmin + 'drafts/' + draft.id, {
    method: 'PATCH', headers: { ...admin, 'If-Match': '"' + state.revision + '"', 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, remark: '已完成桌面端回归，待团队确认发布时间。' }),
  })
  expect(other.ok).toBe(true)
  await button('保存更改').click()
  await expect(dialog.getByRole('alert')).toContainText('版本列表已变化')
  await expect(button('保存更改')).toBeDisabled()
  await button('重新加载').click()
  await detail.click()
  await expect(dialog).toContainText('已完成桌面端回归')
  await expect(dialog).not.toContainText('陈旧输入')
  await capture('detail')
  await button('编辑').click()
  await capture('edit')
  await upload(publisher.desktop('darwin-arm64', { version, notes: revised }, installer))
  await button('保存更改').click()
  // Close the drawer while the saved list is still being refreshed.
  const refresh = Promise.withResolvers<void>()
  await page.route(url => url.pathname === macAdmin + 'releases', async route => {
    await refresh.promise
    await route.fallback()
  }, { times: 1 })
  try {
    await verifyUpload(page, relay, () => button('确认替换').click())
    await expect(dialog).toContainText('草稿已保存')
    await expect(dialog).toContainText(revised)
    await page.keyboard.press('Escape')
    await expect(detail).toBeDisabled()
    await expect(detail).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog).toHaveCount(0)
  } finally { refresh.resolve() }
  await expect(detail).toBeEnabled()
  await expect(detail).toBeFocused()
  await expect(rows).toHaveCount(6)
  await capture('versions')
  await page.setViewportSize(mobile)
  await capture('versions-mobile')
  await detail.click()
  await dialog.getByText('版本标识与校验信息').click()
  await expect(dialog.getByText('内容 SHA-256')).toBeVisible()
  await expect(dialog).toContainText('内容 SHA-256')
  await capture('detail-mobile')
  await button('关闭').click()
  await page.setViewportSize(desktop)
  await label('版本状态').selectOption('draft')
  await expect(rows).toHaveCount(1)
  await label('搜索版本、标题或说明').fill('未匹配')
  await expect(page.getByText('没有匹配的版本')).toBeVisible()
  await button('清除筛选').click()
  await expect(rows).toHaveCount(6)
  await detail.click()
  await button('发布版本').click()
  await expect(button('取消')).toBeFocused()
  await button('确认发布').click()
  const current = page.getByRole('region', { name: '当前分发' })
  await expect(current).toContainText(version)
  const manifest = await (await latest()).json()
  expect(manifest.notes).toBe(revised)
  expect(manifest.title).toBeUndefined()
  await button('查看详情').click()
  await expect(button('删除')).toHaveCount(0)
  await button('编辑').click()
  await expect(label('选择更新包')).toHaveCount(0)
  await remark.fill('已分发给全体成员')
  await button('保存更改').click()
  await expect(dialog).toContainText('已分发给全体成员')
  expect(await (await latest()).json()).toEqual(manifest)
  await button('撤回版本').click()
  await button('确认撤回').click()
  await expect(current).toContainText('暂无分发')
  expect((await latest()).status).toBe(204)
  await detail.click()
  await button('删除').click()
  await button('确认删除').click()
  await expect(detail).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '版本管理' })).toBeFocused()
  await expect(current).toContainText('须高于 1.4.0')
  await button('新建版本').click()
  await upload(publisher.desktop('darwin-arm64', { version, notes: revised }))
  await expect(dialog).toContainText('版本号须高于')
  await expect(button('保存草稿')).toBeDisabled()
  await upload(publisher.desktop('darwin-arm64', { version: '1.5.0', notes: revised }))
  await button('保存草稿').click()
  await button('删除').click()
  await button('确认删除').click()
  await expect(dialog).toHaveCount(0)
  await button('操作记录').click()
  await label('操作类别').selectOption('release')
  await expect(rows.first()).toContainText('删除草稿')
  await button('下一页').click()
  await expect(rows.last()).toContainText('1.0.0')
  await button('账号管理').click()
  await button('操作记录').click()
  await expect(label('操作类别')).toHaveValue('release')
  await expect(rows.last()).toContainText('1.0.0')
  await button('上一页').click()
  await expect(rows.first()).toContainText('删除草稿')
})

test('relay admin: composing and equivalent search edits keep the results and caret', async ({ page, relay }) => {
  const { button, rows, signIn } = controls(page)
  await seedVersions(relay)
  await createAccount(relay.origin, { handle: 'willow_7', displayName: '李然', password: randomBytes(12).toString('hex') }, adminPassword)
  await page.clock.install()
  await signIn()
  const input = page.getByRole('searchbox')
  const client = await page.context().newCDPSession(page)
  const queries: string[] = []
  page.on('request', request => {
    const q = new URL(request.url()).searchParams.get('q')
    if (q !== null) queries.push(q)
  })
  for (const [section, total, pinyin, chosen, keyword, prefix, literal] of [
    ['账号管理', 2, 'zhou', '周', 'willow_7', ' @', '@周'],
    ['历史版本管理', 5, 'shoufa', '首发', '1.3.0', ' ', '@1'],
  ] as const) {
    await button(section).click()
    await expect(rows).toHaveCount(total)
    queries.length = 0
    await input.focus()
    await client.send('Input.imeSetComposition', { text: pinyin, selectionStart: pinyin.length, selectionEnd: pinyin.length })
    await page.clock.fastForward(300)
    await expect(input).toHaveValue(pinyin)
    await expect(rows).toHaveCount(total)
    await client.send('Input.insertText', { text: chosen })
    await expect(rows).toContainText([chosen])
    await input.fill(keyword)
    await expect(rows).toContainText([keyword])
    await input.press('Home')
    await page.keyboard.insertText(prefix)
    expect(await rows.count()).toBe(1)
    await page.clock.fastForward(300)
    await expect(input).toHaveValue(prefix + keyword)
    await expect(input).toHaveJSProperty('selectionStart', prefix.length)
    await input.fill(literal)
    await expect(page.getByText(/^没有匹配的/)).toBeVisible()
    expect(queries).toEqual([chosen, keyword, literal])
    await button('清除筛选').click()
    await expect(input).toHaveValue('')
    await expect(input).toBeFocused()
    await expect(rows).toHaveCount(total)
    await button('版本管理').click()
  }
})

test('relay admin: a new search, navigation and an audit filter cancel unfinished list bodies', async ({ page, relay }) => {
  const { button, label, rows, signIn } = controls(page)
  const search = label('搜索账号或昵称')
  const category = label('操作类别')
  async function interrupt(list: string, start: () => Promise<unknown>, replace: () => Promise<unknown>) {
    const path = '/v1/admin/' + list
    let blocked: ServerResponse | undefined
    let disconnected = false
    // Let the relay send headers and start the JSON body, but never finish this one response.
    function stall(req: IncomingMessage, res: ServerResponse) {
      if (blocked || req.method !== 'GET' || new URL(req.url!, relay.origin).pathname !== path) return
      blocked = res
      res.end = () => { res.write('{'); return res }
      res.once('close', () => { disconnected = !res.writableFinished })
    }
    relay.server.prependListener('request', stall)
    try {
      const headers = page.waitForResponse(res => new URL(res.url()).pathname === path)
      await start()
      expect((await headers).ok()).toBe(true)
      await replace()
      await expect.poll(() => disconnected).toBe(true)
      await expect(button('刷新')).toBeEnabled()
      await expect(page.getByRole('alert')).toHaveCount(0)
    } finally {
      relay.server.off('request', stall)
      blocked?.destroy()
    }
  }

  await signIn()
  await button('账号管理').click()
  await expect(rows.first()).toContainText('周予安')
  await interrupt('accounts', () => search.fill('予安'), () => search.fill('周'))
  await expect(search).toBeFocused()
  await expect(rows.first()).toContainText('周予安')
  await button('版本管理').click()
  await button('历史版本管理').click()
  await expect(button('新建版本')).toBeEnabled()
  await interrupt('desktop/darwin-arm64/releases', () => label('搜索版本、标题或说明').fill('1.2'), () => button('操作记录').click())
  await interrupt('audit', () => category.selectOption('release'), () => category.selectOption('account'))
  await expect(category).toHaveValue('account')
  await button('版本管理').click()
  await button('历史版本管理').click()
  await expect(label('搜索版本、标题或说明')).toHaveValue('1.2')
  await expect(page.getByText('没有匹配的版本')).toBeVisible()
})

test('relay admin: a failed search keeps focus and retry never restores an earlier account result', async ({ page, relay }) => {
  const { button, label, rows, signIn } = controls(page)
  const search = label('搜索账号或昵称')
  const accounts = page.getByRole('region', { name: '成员账号' })
  const alert = accounts.getByRole('alert')
  const writes: string[] = []
  page.on('request', request => { if (request.method() !== 'GET') writes.push(request.method()) })
  await page.setViewportSize({ width: 1152, height: 720 })
  await signIn()
  expect(await page.locator('.brand strong').evaluate(node =>
    node.clientHeight <= Math.ceil(parseFloat(getComputedStyle(node).lineHeight)) &&
    node.parentElement!.scrollWidth <= node.parentElement!.clientWidth)).toBe(true)
  await button('账号管理').click()
  await expect(rows.first()).toContainText('周予安')
  const before = await search.boundingBox()
  const query = (q: string) => (url: URL) => url.origin === relay.origin &&
    url.pathname === '/v1/admin/accounts' && url.searchParams.get('q') === q
  // Hold the parsed result, not the network request: abort cannot undo a completed body read.
  const late = await page.evaluateHandle(() => {
    const parse = Response.prototype.json
    const parsed = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    Response.prototype.json = async function () {
      const data = await parse.call(this)
      if (new URL(this.url).searchParams.get('q') === '予安') {
        Response.prototype.json = parse
        parsed.resolve()
        await resume.promise
      }
      return data
    }
    return { parsed: parsed.promise, release: resume.resolve }
  })
  await page.route(query('周'), route =>
    route.fulfill({ status: 503, json: { message: '暂时无法读取账号' } }), { times: 1 })
  try {
    const response = page.waitForResponse(res => query('予安')(new URL(res.url())))
    await search.fill('予安')
    expect(await (await response).finished()).toBeNull()
    await late.evaluate(state => state.parsed)
    await search.fill('周')
    await expect(alert).toContainText('暂时无法读取账号')
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('周')
    await expect(button('新建账号')).toBeDisabled()
    await expect(button('清除筛选')).toBeEnabled()
    expect(await search.boundingBox()).toEqual(before)
  } finally {
    await late.evaluate(async state => {
      state.release()
      await new Promise(resolve => requestAnimationFrame(resolve))
    })
    await late.dispose()
  }
  await expect(alert).toBeVisible()
  await expect(rows).toHaveCount(0)
  await expect(accounts).not.toContainText(/共 .* 条/)
  const retry = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<void>()
  await page.route(query('周'), async route => {
    reading.resolve()
    await retry.promise
    await route.fallback()
  }, { times: 1 })
  try {
    await button('重新加载').click()
    await reading.promise
    await expect(search).toBeFocused()
    await expect(rows).toHaveCount(0)
    await expect(button('停用')).toHaveCount(0)
    await expect(button('新建账号')).toBeDisabled()
  } finally { retry.resolve() }
  await expect(rows.first()).toContainText('周予安')
  await expect(button('新建账号')).toBeEnabled()
  await expect(search).toHaveValue('周')
  expect(writes).toEqual([])
})

test('relay admin: history and audit filters survive failed reads and allow correction without a write', async ({ page, relay }) => {
  const { button, label, rows, signIn, capture } = controls(page)
  const fail = (path: string) => page.route(url => url.pathname === '/v1/admin/' + path,
    route => route.abort(), { times: 1 })
  const alert = page.getByRole('alert')
  const category = label('操作类别')
  const search = label('搜索版本、标题或说明')
  const status = label('版本状态')
  const writes: string[] = []
  page.on('request', request => { if (request.method() !== 'GET') writes.push(request.method()) })
  await seedVersions(relay)
  await page.setViewportSize({ width: 885, height: 620 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await signIn()
  await fail('audit')
  await button('操作记录').click()
  await expect(alert).toContainText('检查网络')
  await expect(category).toBeEnabled()
  await category.selectOption('release')
  await expect(rows.first()).toContainText('发布版本')
  await fail('audit')
  await category.focus()
  await category.selectOption('account')
  await expect(alert).toContainText('检查网络')
  await expect(category).toBeFocused()
  await expect(category).toHaveValue('account')
  await expect(rows).toHaveCount(0)
  await button('清除筛选').click()
  await expect(category).toHaveValue('all')
  await expect(rows.first()).toContainText('发布版本')
  await button('版本管理').click()
  await button('历史版本管理').click()
  await expect(rows).toHaveCount(5)
  await page.setViewportSize({ width: 360, height: 740 })
  const before = await search.boundingBox()
  await fail('desktop/darwin-arm64/releases')
  await search.fill('1.3')
  await status.focus()
  await expect(alert).toContainText('检查网络')
  await expect(status).toBeFocused()
  await expect(search).toHaveValue('1.3')
  expect(await search.boundingBox()).toEqual(before)
  await expect(rows).toHaveCount(0)
  await expect(button('查看详情')).toHaveCount(0)
  await expect(button('新建版本')).toBeDisabled()
  await capture('history-read-error')
  await search.fill('1.3.0')
  await expect(rows).toHaveCount(1)
  await expect(button('查看 1.3.0 详情')).toBeEnabled()
  await expect(search).toBeFocused()
  await expect(alert).toHaveCount(0)
  expect(writes).toEqual([])
})

test('relay admin: optional nickname, account lookup and fresh filters belong to one admin session', async ({ page, relay }) => {
  const { button, label, rows, dialog, capture, signIn } = controls(page)
  const password = randomBytes(12).toString('hex')
  const account = label('账号')
  const initial = label('初始密码')
  const search = label('搜索账号或昵称')
  const category = label('操作类别')
  const historySearch = label('搜索版本、标题或说明')
  let creates = 0
  page.on('request', request => {
    if (request.url() === relay.origin + '/v1/admin/accounts' && request.method() === 'POST') creates++
  })
  await signIn()
  await button('账号管理').click()
  await button('新建账号').click()
  await expect(label('昵称')).not.toHaveAttribute('required')
  await expect(label('确认密码')).toHaveCount(0)
  await account.fill('Bad handle')
  await initial.fill(password)
  await button('创建账号').click()
  await expect(account).toBeFocused()
  await account.fill('x'.repeat(33))
  await button('创建账号').click()
  await expect(account).toBeFocused()
  await account.fill('  willow_7  ')
  await label('昵称').fill('   ')
  await initial.fill('short')
  await button('创建账号').click()
  await expect(initial).toBeFocused()
  await initial.fill('        ')
  await button('创建账号').click()
  await expect(dialog).toBeVisible()
  expect(creates).toBe(0)
  await initial.fill(password)
  await button('显示初始密码').click()
  await expect(initial).toHaveAttribute('type', 'text')
  await button('显示初始密码').click()
  await expect(initial).toHaveAttribute('type', 'password')
  await button('创建账号').click()
  const member = rows.filter({ hasText: '@willow_7' })
  await expect(member.getByText('@willow_7', { exact: true })).toBeVisible()
  const created = await fetch(relay.origin + '/v1/admin/accounts?q=willow_7', { headers: admin })
  expect((await created.json()).items).toMatchObject([{ handle: 'willow_7', displayName: 'willow_7' }])
  expect(creates).toBe(1)
  await search.fill('@willow_7')
  await label('账号状态').selectOption('enabled')
  await label('账号来源').selectOption('local')
  await expect(rows).toHaveCount(1)
  await expect(button('新建账号')).toBeEnabled()
  await page.setViewportSize({ width: 320, height: 640 })
  await capture('filtered-members-compact')
  await button('操作记录').click()
  await category.selectOption('account')
  await expect(button('查找账号 @willow_7')).toBeEnabled()
  await button('登录管理').click()
  await label('应用 ID（Client ID）').fill('unsaved')
  await label('应用密钥（Client Secret）').fill(randomBytes(16).toString('hex'))
  await createAccount(relay.origin, { handle: 'willow_72', displayName: '李然', password: randomBytes(12).toString('hex') }, adminPassword)
  const requested = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  await page.route(url => url.pathname === '/v1/admin/accounts', async route => {
    requested.resolve()
    await resume.promise
    await route.fallback()
  }, { times: 1 })
  try {
    await button('账号管理').click()
    await requested.promise
    await expect(button('新建账号')).toBeDisabled()
    await expect(rows).toHaveCount(0)
  } finally { resume.resolve() }
  await expect(search).toHaveValue('@willow_7')
  await expect(label('账号状态')).toHaveValue('enabled')
  await expect(label('账号来源')).toHaveValue('local')
  await expect(rows).toHaveCount(2)
  await button('清除筛选').click()
  await expect(search).toHaveValue('')
  await expect(label('账号状态')).toHaveValue('all')
  await expect(label('账号来源')).toHaveValue('all')
  await expect(rows).toHaveCount(3)
  await button('登录管理').click()
  await expect(label('应用 ID（Client ID）')).toHaveValue('')
  await expect(label('应用密钥（Client Secret）')).toHaveValue('')
  await button('操作记录').click()
  await expect(category).toHaveValue('account')
  await button('查找账号 @willow_7').click()
  await expect(search).toHaveValue('willow_7')
  await expect(rows).toHaveCount(2)

  await button('版本管理').click()
  await button('历史版本管理').click()
  await button('Windows').click()
  await label('版本状态').selectOption('draft')
  await historySearch.fill('1.2')
  await expect(page.getByText('没有匹配的版本')).toBeVisible()
  await button('返回版本管理').click()
  await button('历史版本管理').click()
  await expect(button('Windows')).toHaveAttribute('aria-pressed', 'true')
  await expect(historySearch).toHaveValue('1.2')
  await expect(label('版本状态')).toHaveValue('draft')
  await capture('history-filters-compact')
  await button('退出登录').click()
  await signIn()
  await button('历史版本管理').click()
  await expect(button('macOS')).toHaveAttribute('aria-pressed', 'true')
  await expect(historySearch).toHaveValue('')
  await button('Windows').click()
  await expect(historySearch).toHaveValue('')
  await expect(label('版本状态')).toHaveValue('all')
  await button('操作记录').click()
  await expect(category).toHaveValue('all')
  await button('账号管理').click()
  await expect(search).toHaveValue('')
  await expect(rows).toHaveCount(3)
})

test('relay admin: account lifecycle, enterprise settings, protected secrets, category filters and logout', async ({ page, relay }) => {
  const { origin } = relay
  const { button, label, rows, dialog, capture, signIn } = controls(page)
  const password = randomBytes(12).toString('hex')
  const replacement = randomBytes(12).toString('hex')
  const secret = randomBytes(24).toString('hex')
  const rotated = randomBytes(24).toString('hex')
  const member = rows.filter({ hasText: '@lin' })
  const app = page.getByRole('switch', { name: '钉钉企业登录' })
  const save = button('保存设置')
  const appSecret = label('应用密钥（Client Secret）')
  const callback = 'https://relay.example/v1/auth/dingtalk/callback'
  const methods = () => fetch(origin + '/v1/auth/methods').then(result => result.json())
  const login = async (value: string) => (await fetch(origin + '/v1/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ handle: 'lin', password: value }),
  })).status
  async function saveSettings() {
    await save.click()
    const completed = page.waitForResponse(response =>
      response.url() === origin + '/v1/admin/login' && response.request().method() === 'GET')
    await button('确认保存').click()
    expect((await completed).ok()).toBe(true)
    await expect(appSecret).toHaveValue('')
  }
  await signIn()
  for (const [handle, displayName] of [['chen', '陈晓'], ['xuyue', '许悦'], ['wzhang', '张文远']]) {
    await createAccount(origin, { handle, displayName, password: randomBytes(12).toString('hex') }, adminPassword)
  }
  await button('账号管理').click()
  await button('新建账号').click()
  await expect(label('账号')).toBeFocused()
  await label('账号').fill('lin')
  await label('昵称').fill('林清禾')
  await label('初始密码').fill(password)
  await expect(label('确认密码')).toHaveCount(0)
  await button('创建账号').click()
  await expect(member).toContainText('已启用')
  expect(await login(password)).toBe(200)
  await member.getByRole('button', { name: '重置密码' }).click()
  await label('新密码').fill(replacement)
  await label('确认密码').fill(password)
  await dialog.getByRole('button', { name: '重置密码' }).click()
  await expect(label('确认密码')).toBeFocused()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await label('确认密码').fill(replacement)
  await dialog.getByRole('button', { name: '重置密码' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('关联授权')
  await button('确认重置').click()
  await expect(dialog).toHaveCount(0)
  expect(await login(password)).toBe(401)
  expect(await login(replacement)).toBe(200)
  await member.getByRole('button', { name: '停用' }).click()
  await button('确认停用').click()
  await expect(member).toContainText('已停用')
  expect(await login(replacement)).toBe(401)
  await label('账号状态').selectOption('disabled')
  await expect(rows).toHaveCount(1)
  await button('恢复').click()
  await button('确认恢复').click()
  await expect(rows).toHaveCount(0)
  expect(await login(replacement)).toBe(200)
  await button('清除筛选').click()
  await label('账号来源').selectOption('dingtalk')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('周予安')
  await expect(button('重置密码')).toHaveCount(0)
  await label('账号来源').selectOption('all')
  await label('搜索账号或昵称').fill('清禾')
  await expect(rows).toHaveCount(1)
  await expect(member).toContainText('林清禾')
  await label('搜索账号或昵称').clear()
  await expect(rows).toHaveCount(5)
  await expect(button('新建账号')).toBeEnabled()
  await capture('accounts')
  await page.setViewportSize(mobile)
  await capture('accounts-mobile')
  await page.setViewportSize(desktop)
  await button('登录管理').click()
  await expect(page.getByText('始终开启')).toBeVisible()
  await expect(app).toBeDisabled()
  await expect(page.locator('.identity')).toContainText('管理员')
  await expect(page.locator('#admin')).not.toContainText(/127\.0\.0\.1|relay\.example/)
  await expect(page.locator('[title*="127.0.0.1"],[title*="relay.example"],[aria-label*="relay.example"]')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: '回调地址' })).toHaveCount(0)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  await button('复制回调地址').click()
  await expect(page.getByRole('status')).toHaveText('已复制')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(callback)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
  })
  await button('复制回调地址').click()
  await expect(page.getByRole('status')).toHaveText('请允许访问剪贴板后重试')
  await expect(page.locator('#admin')).not.toContainText('relay.example')
  await page.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard'))
  await label('应用 ID（Client ID）').fill('ding-app')
  await label('企业 ID（CorpId）').fill('corp-demo')
  await expect(app).toBeDisabled()
  await appSecret.fill(secret)
  await app.check()
  await saveSettings()
  await expect(app).toBeChecked()
  expect(await methods()).toEqual({ password: true, dingtalk: true })
  await app.uncheck()
  await saveSettings()
  expect(await methods()).toEqual({ password: true, dingtalk: false })
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await app.check()
  await saveSettings()
  await label('企业 ID（CorpId）').fill('corp-different')
  await expect(save).toBeDisabled()
  await expect(page.getByRole('alert')).toContainText('更换应用或企业')
  await label('企业 ID（CorpId）').fill('corp-demo')
  await appSecret.fill(rotated)
  await saveSettings()
  await button('刷新').click()
  await expect(app).toBeChecked()
  await capture('settings')
  await page.setViewportSize(mobile)
  await capture('settings-mobile')
  await app.uncheck()
  await label('清除已保存的密钥').check()
  await saveSettings()
  await expect(app).toBeDisabled()
  expect(await methods()).toEqual({ password: true, dingtalk: false })
  await expect(label('清除已保存的密钥')).toHaveCount(0)
  await page.setViewportSize(desktop)
  await button('操作记录').click()
  await expect(rows.first()).toContainText('关闭登录')
  await capture('audit')
  await label('操作类别').selectOption('login')
  await expect(rows.filter({ hasText: '停用账号' })).toHaveCount(0)
  await expect(rows.filter({ hasText: '更换密钥' })).toHaveCount(1)
  await expect(rows.filter({ hasText: '清除密钥' })).toHaveCount(1)
  await label('操作类别').selectOption('account')
  await expect(rows.filter({ hasText: '重置密码' })).toHaveCount(1)
  await expect(rows.filter({ hasText: '重新登录' })).toHaveCount(0)
  await page.setViewportSize(mobile)
  await capture('audit-mobile')
  const log = await (await fetch(origin + '/v1/admin/audit', { headers: admin })).text()
  const settings = await (await fetch(origin + '/v1/admin/login', { headers: admin })).text()
  for (const value of [passwordMarker, admin.Authorization.slice(6), secret, rotated, password, replacement]) {
    expect((settings + log + page.url()).includes(value)).toBe(false)
  }
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie])).toEqual([0, 0, ''])
  await button('退出登录').click()
  await expect(label('管理员密码')).toHaveValue('')
  await capture('sign-in-mobile')
  await signIn()
  await page.reload()
  await expect(label('管理员密码')).toHaveValue('')
})

test.describe('without release or enterprise keys', () => {
  test.use({ configured: false })
  test('relay admin: account management remains available, a rejected credential ends the session', async ({ page, relay }) => {
    const { button, label, signIn } = controls(page)
    await signIn()
    await expect(label('选择更新包')).toBeEnabled()
    await expect(label('选择安装包')).toBeEnabled()
    await expect(page.getByText(/发行公钥|验签/)).toHaveCount(0)
    await button('历史版本管理').click()
    await expect(button('新建版本')).toBeEnabled()
    await expect(page.getByText(/发行公钥|验签/)).toHaveCount(0)
    await button('登录管理').click()
    await expect(page.getByRole('switch')).toBeDisabled()
    await expect(label('应用密钥（Client Secret）')).toHaveCount(0)
    await button('配置企业应用').click()
    await expect(label('应用密钥（Client Secret）')).toBeDisabled()
    await expect(button('复制回调地址')).toHaveCount(0)
    await expect(page.locator('.login-settings')).toContainText('配置钉钉登录的回调地址')
    await expect(page.locator('.login-settings')).not.toContainText(/SPARK_|127\.0\.0\.1/)
    await button('账号管理').click()
    await expect(button('新建账号')).toBeEnabled()
    await expect(page.getByText('还没有成员账号')).toBeVisible()
    await label('搜索账号或昵称').fill('filter-before-expiry')
    await expect(button('刷新')).toBeEnabled()
    await page.route(relay.origin + '/v1/admin/accounts**', route =>
      route.continue({ headers: { ...route.request().headers(), authorization: adminAuthorization('wrong-password') } }), { times: 1 })
    await button('刷新').click()
    await expect(label('管理员密码')).toHaveValue('')
    await expect(page.getByRole('alert')).toContainText('重新登录')
    await expect(button('新建账号')).toHaveCount(0)
    await signIn()
    await button('账号管理').click()
    await expect(label('搜索账号或昵称')).toHaveValue('')
  })
})

test.describe('public installer downloads', () => {
  test.use({ configured: false })
  const sha256 = 'a'.repeat(64)
  const installers = ['android', 'darwin-arm64', 'win32-x64'].map(target => ({
    name: 'Spark-' + target, target, version: '0.1.0', sha256, size: 2048, url: '/v1/downloads/' + target + '/' + sha256,
  }))

  test('OS priority keeps other platforms reachable without guessing compatibility or starting a download', async ({ page, relay }) => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
    const mobileFiles = installers.map(file => ({
      ...file,
      version: file.target === 'win32-x64' ? '2099.999.999' : file.version,
      size: file.target === 'darwin-arm64' ? Math.round(325.9 * 1024 * 1024) : file.size,
    }))
    const downloads: string[] = []
    for (const [userAgent, maxTouchPoints, width, colorScheme, preferred] of [
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0, 1360, 'light', 'Windows'],
      [mac, 0, 768, 'dark', 'macOS'],
      [devices['Pixel 5'].userAgent, 5, 320, 'dark', 'Android'],
      [devices['iPhone 13'].userAgent, 5, 375, 'light', null],
      [mac, 5, 820, 'light', null], // iPadOS in desktop mode
      ['Mozilla/5.0 (X11; Linux x86_64)', 0, 1024, 'dark', null],
    ] as const) {
      const visitor = await page.context().newPage()
      try {
        visitor.on('download', file => downloads.push(file.suggestedFilename()))
        await visitor.addInitScript(({ userAgent, maxTouchPoints }) => {
          Object.defineProperties(navigator, { userAgent: { value: userAgent }, maxTouchPoints: { value: maxTouchPoints } })
        }, { userAgent, maxTouchPoints })
        await visitor.emulateMedia({ colorScheme })
        await visitor.setViewportSize({ width, height: 620 })
        const files = preferred === 'Android' ? mobileFiles : installers
        await visitor.route(relay.origin + '/v1/downloads', route => route.fulfill({ json: { installers: files } }))
        await visitor.goto(relay.origin + '/download/')
        const links = visitor.getByRole('link')
        const current = visitor.getByText('当前系统', { exact: true })
        await expect(links).toHaveCount(3)
        await expect(visitor.getByRole('button', { name: /刷新|重试/ })).toHaveCount(0)
        await expect(visitor.locator('main')).not.toContainText(/已检测|兼容|推荐|管理员|SHA-256|团队账号|https?:\/\//)
        await expect(visitor.getByRole('article', { name: 'macOS' })).toContainText('Apple 芯片 · DMG')
        await expect(visitor.getByRole('article', { name: 'Windows' })).toContainText('x64 · EXE')
        await expect(visitor.getByRole('article', { name: 'Android' })).toContainText('8.0 及以上 · APK')
        if (preferred === 'Android') {
          const card = visitor.getByRole('article', { name: 'macOS' })
          await visitor.locator('article .row, article p').evaluateAll(nodes => {
            for (const node of nodes) (node as HTMLElement).style.fontSize = '17px'
          })
          await expect(card.getByRole('link')).toHaveAccessibleDescription('Apple 芯片 · DMG v0.1.0 · 325.90 MB')
          expect(await card.getByText('325.90 MB').evaluate(label => {
            const range = document.createRange()
            range.selectNodeContents(label.lastChild!)
            return range.getClientRects().length
          })).toBe(1)
          expect(await visitor.locator('article, article p, article .row > span').evaluateAll(nodes =>
            nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true)
        }
        if (preferred) {
          const first = visitor.getByRole('article').first()
          await expect(first).toHaveAccessibleName(preferred)
          await expect(first.getByText('当前系统')).toBeVisible()
          await expect(links.first()).toHaveAccessibleName('下载 ' + preferred + ' 版')
          await expect(links.first()).toHaveAccessibleDescription(/(DMG|EXE|APK).*v0\.1\.0 · 2\.0 KB/)
          await expect(links.first()).toBeInViewport({ ratio: 1 })
          await visitor.keyboard.press('Tab')
          await expect(links.first()).toBeFocused()
        }
        await expect(current).toHaveCount(preferred ? 1 : 0)
        expect(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      } finally { await visitor.close() }
    }
    expect(downloads).toEqual([])
  })

  test('WebView loads downloads and retains distinct deadlines for login guidance and files', async ({ page, relay }) => {
    await olderWebView(page)
    const release = Promise.withResolvers<void>()
    let stalled = false
    let pending = 0
    for (const [path, json] of [['auth/methods', { dingtalk: true }], ['downloads', { installers }]] as const) {
      await page.route(relay.origin + '/v1/' + path, async route => {
        if (!stalled) return route.fulfill({ json })
        pending++
        await release.promise
        await route.abort()
      })
    }
    const status = page.getByRole('status')
    const links = page.getByRole('link')
    await page.goto(relay.origin + '/download/')
    await expect(links).toHaveCount(3)
    await expect(status).toContainText('使用钉钉登录 Spark')
    stalled = true
    try {
      await page.clock.fastForward(60_000)
      await expect.poll(() => pending).toBe(2)
      await page.clock.fastForward(4_999)
      await expect(status).toContainText('使用钉钉登录 Spark')
      await page.clock.fastForward(1)
      await expect(status).toContainText('安装后，请登录 Spark。')
      await page.clock.fastForward(9_999)
      await expect(links).toHaveCount(3)
      await page.clock.fastForward(1)
      await expect(page.getByRole('alert')).toContainText('检查网络')
      await expect(links).toHaveCount(0)
    } finally { release.resolve() }
    stalled = false
    await page.clock.resume()
    await page.getByRole('button', { name: '重试' }).press('Enter')
    await expect(links).toHaveCount(3)
    await expect(status).toContainText('使用钉钉登录 Spark')
  })

  test('visible listings refresh quietly and coalesce return events after a hidden withdrawal', async ({ page, relay }) => {
    let files = installers
    let lists = 0
    let methods = 0
    await page.clock.install()
    await page.clock.pauseAt(new Date(Date.now() + 1000))
    await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0)' }))
    await page.route(relay.origin + '/v1/downloads', route => {
      lists++
      return route.fulfill({ json: { installers: files } })
    })
    await page.route(relay.origin + '/v1/auth/methods', route => {
      methods++
      return route.fulfill({ json: { password: true, dingtalk: methods === 1 } })
    })
    const hide = (hidden: boolean) => page.evaluate(value => {
      Object.defineProperty(document, 'hidden', { configurable: true, value })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    await page.goto(relay.origin + '/download/')
    const windows = page.getByRole('article', { name: 'Windows' })
    const guide = page.getByRole('dialog')
    await windows.getByRole('button', { name: '安装说明' }).click()
    await expect(guide).toContainText('使用钉钉登录 Spark')
    await page.clock.fastForward(59_999)
    expect([lists, methods]).toEqual([1, 1])
    await page.clock.fastForward(1)
    await expect(guide).not.toContainText('钉钉')
    await expect(guide).toContainText('登录 Spark')
    await expect.poll(() => [lists, methods]).toEqual([2, 2])
    await hide(true)
    files = installers.filter(item => item.target !== 'win32-x64')
    await page.clock.fastForward(180_000)
    expect([lists, methods]).toEqual([2, 2])
    await hide(false)
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      for (let i = 0; i < 10; i++) window.dispatchEvent(new Event('focus'))
    })
    await page.clock.fastForward(3_000)
    await expect(guide).toHaveCount(0)
    await expect(windows).toHaveCount(0)
    await expect(page.getByText('暂无安装包：Windows', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Windows 安装说明' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '下载 Windows 版' })).toHaveCount(0)
    await expect(page.getByText('当前系统')).toHaveCount(0)
    await expect(page.getByRole('link')).toHaveCount(2)
    expect([lists, methods]).toEqual([3, 3])
  })

  test('download guidance follows available methods without blocking files or trusting stale responses', async ({ page, relay }) => {
    const { origin } = relay
    const methods = origin + '/v1/auth/methods'
    const waiting = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let mode = 'enabled'
    await page.route(origin + '/v1/downloads', route => route.fulfill({ json: { installers } }))
    await page.route(methods, async route => {
      const response = mode
      if (response === 'slow') {
        waiting.resolve()
        await resume.promise
      }
      await route.fulfill({
        status: response === 'failure' ? 503 : 200,
        json: { password: true, dingtalk: response === 'invalid' ? 'true' : true },
      })
    })
    const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const guidance = page.getByRole('status')
    const guide = page.getByRole('dialog')
    const links = page.getByRole('link')
    await page.goto(origin + '/download/')
    await expect(guidance).toContainText('使用钉钉登录 Spark')
    await expect(links).toHaveCount(3)
    for (const name of ['macOS', 'Windows', 'Android']) {
      await page.getByRole('article', { name }).getByRole('button', { name: '安装说明' }).click()
      await expect(guide).toContainText('使用钉钉登录 Spark')
      await expect(guide).not.toContainText('团队账号')
      await guide.getByRole('button', { name: '关闭' }).click()
    }
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(links).toHaveCount(0)
    mode = 'slow'
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await waiting.promise
      await expect(links).toHaveCount(3)
      await expect(guidance).toContainText('安装后，请登录 Spark。')
      mode = 'invalid'
      const next = page.waitForResponse(methods)
      await refresh()
      await next
    } finally { resume.resolve() }
    await expect(links).toHaveCount(3)
    await expect(guidance).not.toContainText('钉钉')
    mode = 'enabled'
    await refresh()
    await expect(guidance).toContainText('使用钉钉登录 Spark')
    await page.getByRole('article', { name: 'Android' }).getByRole('button', { name: '安装说明' }).click()
    await expect(guide).toContainText('使用钉钉登录 Spark')
    mode = 'failure'
    const failed = page.waitForResponse(methods)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect((await failed).status()).toBe(503)
    await expect(guide).toContainText('在电脑上登录 Spark')
    await expect(guide).not.toContainText(/钉钉|团队账号/)
    await guide.getByRole('button', { name: '关闭' }).click()
    await expect(links).toHaveCount(3)
    await expect(guidance).toContainText('安装后，请登录 Spark。')
  })

  test('installation guides return focus unless another platform was selected after closing', async ({ page, relay }) => {
    await page.clock.install()
    await page.clock.pauseAt(new Date(Date.now() + 1000))
    await page.setViewportSize({ width: 320, height: 680 })
    await page.route(relay.origin + '/v1/downloads', route => route.fulfill({ json: { installers } }))
    await page.goto(relay.origin + '/download/')
    const windows = page.getByRole('button', { name: 'Windows 安装说明' })
    const mac = page.getByRole('button', { name: 'macOS 安装说明' })
    const guide = page.getByRole('dialog')
    const close = guide.getByRole('button', { name: '关闭' })

    // Also cover both dialogs closing before either deferred focus callback runs.
    for (const flushBeforeEnter of [true, false]) {
      await windows.click()
      await close.click()
      await expect(guide).toHaveCount(0)
      await mac.focus()
      if (flushBeforeEnter) await page.clock.fastForward(1)
      await expect(mac).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(guide).toHaveAccessibleName('macOS 安装说明')
      await expect(guide).toContainText('应用程序')
      await page.keyboard.press('Escape')
      await expect(guide).toHaveCount(0)
      await page.clock.fastForward(1)
      await expect(mac).toBeFocused()
    }

    await windows.click()
    await close.click()
    await expect(guide).toHaveCount(0)
    await page.clock.fastForward(1)
    await expect(windows).toBeFocused()
  })

  test('admin uploads raw installers without a key; a visitor downloads each platform and sees withdrawal', async ({ page, relay }) => {
    const { signIn, label, button, capture } = controls(page)
    const { origin } = relay
    await signIn()
    const publicRequests: string[] = []
    const problems: string[] = []
    page.context().on('request', req => {
      const url = new URL(req.url())
      if (!url.pathname.startsWith('/download/') && !url.pathname.startsWith('/v1/downloads') &&
        url.pathname !== '/v1/auth/methods') return
      publicRequests.push(url.pathname)
      if (url.origin !== origin || req.headers().authorization || credentialInUrl(req.url())) problems.push('credentials')
    })
    const opening = page.waitForEvent('popup')
    await page.getByRole('link', { name: '打开下载页' }).click()
    const visitor = await opening
    visitor.on('pageerror', error => problems.push(error.name))
    visitor.on('console', entry => {
      if (/violates.*content security policy/i.test(entry.text())) problems.push('policy')
    })
    const refresh = () => visitor.evaluate(() => window.dispatchEvent(new Event('focus')))
    const missing = visitor.getByText(/^暂无安装包：/)
    const link = (os: string) => visitor.getByRole('link', { name: '下载 ' + os + ' 版' })
    await expect(visitor).toHaveURL(origin + '/download/')
    await expect(visitor.getByRole('heading', { name: '下载 Spark Harness' })).toBeVisible()
    await expect(visitor.getByRole('status')).toHaveText('暂无可下载的安装包。')
    await expect(visitor.getByRole('article')).toHaveCount(0)
    await expect(visitor.getByRole('link')).toHaveCount(0)
    await expect(visitor.getByRole('button')).toHaveCount(0)
    await expect(missing).toHaveCount(0)
    expect(await visitor.evaluate(() => !!window.opener)).toBe(false)
    await expect(visitor.getByText(/管理令牌|管理员密码|历史版本|iOS/i)).toHaveCount(0)
    const android = visitor.getByRole('article', { name: 'Android' })
    const choose = (name: string, buffer: Buffer) =>
      label('选择安装包').setInputFiles({ name, buffer, mimeType: 'application/octet-stream' })
    const confirm = button('确认发布安装包')
    await choose('update.exe', installerFixture('win32-x64'))
    await expect(page.getByRole('alert')).toContainText('原名')
    await expect(confirm).toHaveCount(0)
    await choose('Spark-Harness-1.2.3-android-unsigned.apk', apkFixture())
    await expect(page.getByRole('alert')).toContainText('原名')
    await choose('Spark-Harness-1.1000.3-android.apk', apkFixture())
    await expect(page.getByRole('alert')).toContainText('版本号')
    await expect(confirm).toHaveCount(0)
    await page.setViewportSize(mobile)
    for (const [os, target, extension, remaining] of [
      ['macOS', 'darwin-arm64', 'dmg', 'Windows、Android'], ['Windows', 'win32-x64', 'exe', 'Android'],
      ['Android', 'android', 'apk', ''],
    ] as const) {
      const name = 'Spark-Harness-1.2.3-' + target + '.' + extension
      const bytes = target === 'android' ? apkFixture() : installerFixture(target)
      if (target === 'android') {
        await choose(name, apkFixture({ debug: true }))
        await confirm.click()
        await expect(page.getByRole('alert')).toContainText('APK 校验失败')
        await expect(link(os)).toHaveCount(0)
      }
      await choose(name, bytes)
      await expect(confirm).toBeEnabled()
      if (os === 'macOS') {
        await button('移除安装包').click()
        await expect(label('选择安装包')).toBeFocused()
        await expect(confirm).toHaveCount(0)
        await choose(name, bytes)
        await capture('installer-selection')
      }
      if (target === 'android') {
        await expect(page.getByText('Android · 1.2.3', { exact: true })).toBeVisible()
        await capture('apk-preview-mobile')
      }
      await expect(link(os)).toHaveCount(0)
      await confirm.click()
      await expect(confirm).toHaveCount(0)
      await expect(page.getByRole('alert')).toHaveCount(0)
      const latest = await fetch(origin + '/v1/updates/desktop/' + target + '/latest')
      expect(latest.status).toBe(target === 'android' ? 404 : 204)
      await refresh()
      await expect(link(os)).toHaveAttribute('download', name)
      if (remaining) await expect(missing).toHaveText('暂无安装包：' + remaining)
      else await expect(missing).toHaveCount(0)
      await expect(visitor.getByRole('button', { disabled: true })).toHaveCount(0)
      const pending = visitor.waitForEvent('download')
      await link(os).click()
      const file = await pending
      expect(file.suggestedFilename()).toBe(name)
      const stream = await file.createReadStream()
      const chunks: Buffer[] = []
      for await (const part of stream) chunks.push(part)
      expect(Buffer.concat(chunks).equals(bytes)).toBe(true)
    }
    await capture('raw-installers')
    await page.setViewportSize(desktop)
    await capture('all-platforms')
    await expect(android).toContainText('8.0 及以上 · APK')
    await expect(android).toContainText('v1.2.3 · ')
    const articles = visitor.getByRole('article')
    expect(await articles.evaluateAll(nodes => new Set(nodes.map(n => n.getBoundingClientRect().top)).size)).toBe(1)
    const shot = async (name: string) => {
      // The decorative SVG intentionally extends beyond main. Test usable content and the actual viewport.
      expect(await visitor.evaluate(() => Array.from(document.querySelectorAll('html, h1, .intro, .platforms, article, .guide'))
        .filter(el => el.scrollWidth > el.clientWidth)
        .map(el => [el.tagName, el.clientWidth, el.scrollWidth]))).toEqual([])
      if (process.env.SPARK_SHOTS) await visitor.screenshot({
        path: join(process.env.SPARK_SHOTS, 'download-' + name + '.png'), animations: 'disabled',
      })
    }
    await visitor.bringToFront()
    await shot('desktop')
    await visitor.setViewportSize({ width: 320, height: 680 })
    await visitor.addInitScript(ua => Object.defineProperty(navigator, 'userAgent', { value: ua }), devices['Pixel 5'].userAgent)
    await visitor.reload()
    await expect(articles.first()).toHaveAccessibleName('Android')
    await expect(link('Android')).toBeInViewport({ ratio: 1 })
    await expect(articles.last().getByRole('button')).toBeInViewport({ ratio: 1 })
    await shot('small')
    const hiddenDetails = /钉钉|团队账号|SHA-256|校验值|[a-f0-9]{64}/i
    await expect(visitor.getByText('安装后，请登录 Spark。')).toBeVisible()
    await expect(visitor.locator('main')).not.toContainText(hiddenDetails)
    const guide = visitor.getByRole('dialog')
    const close = guide.getByRole('button', { name: '关闭' })
    const checkGuide = async (step: string) => {
      await expect(guide).toContainText(step)
      await expect(guide).toContainText('登录 Spark')
      await expect(guide).not.toContainText(hiddenDetails)
      await expect(guide.getByRole('button', { name: '复制校验值' })).toHaveCount(0)
      await expect(guide.getByRole('status')).toHaveCount(0)
    }
    await android.getByRole('button', { name: '安装说明' }).click()
    await checkGuide('电脑在线')
    await expect(guide).toContainText('在手机上登录同一账号，即可连接电脑。')
    await shot('android-help')
    await close.click()
    expect(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await visitor.getByRole('article', { name: 'Windows' }).getByRole('button', { name: '安装说明' }).click()
    await checkGuide('安装向导')
    await close.click()
    const help = visitor.getByRole('article', { name: 'macOS' }).getByRole('button', { name: '安装说明' })
    await help.focus()
    await visitor.keyboard.press('Enter')
    await checkGuide('应用程序')
    await visitor.keyboard.press('Escape')
    await expect(help).toBeFocused()

    await visitor.setViewportSize({ width: 740, height: 358 })
    await expect(articles.last().getByRole('button')).toBeInViewport({ ratio: 1 })
    await shot('compact-landscape')
    await visitor.setViewportSize({ width: 844, height: 390 })
    await expect(link('Android')).toBeInViewport({ ratio: 1 })
    await shot('landscape')
    await help.click()
    await expect(close).toBeInViewport()
    await choose('Spark-Harness-1.2.4-darwin-arm64.dmg', installerFixture('darwin-arm64', 4096))
    await confirm.click()
    await expect(confirm).toHaveCount(0)
    await refresh()
    await expect(guide).toHaveCount(0)
    await help.click()
    await checkGuide('1.2.4')
    await close.click()
    const prior = await link('macOS').getAttribute('href')
    await button('撤回 macOS Apple Silicon 安装包').click()
    await button('取消').click()
    await expect(button('撤回 macOS Apple Silicon 安装包')).toBeFocused()
    await button('撤回 macOS Apple Silicon 安装包').click()
    await button('确认撤回').click()
    await expect(button('撤回 macOS Apple Silicon 安装包')).toHaveCount(0)
    await refresh()
    await expect(link('macOS')).toHaveCount(0)
    await expect(link('Windows')).toBeVisible()
    expect((await fetch(origin + prior)).status).toBe(404)
    const previous = await link('Android').getAttribute('href')
    await button('撤回 Android 安装包').click()
    await button('确认撤回').click()
    await expect(button('撤回 Android 安装包')).toHaveCount(0)
    await refresh()
    await expect(link('Android')).toHaveCount(0)
    await expect(link('Windows')).toBeVisible()
    expect((await fetch(origin + previous)).status).toBe(404)
    await button('操作记录').click()
    await expect(page.locator('tbody tr').first()).toContainText('Android 1.2.3')
    expect(publicRequests).toContain('/v1/downloads')
    expect(publicRequests).toContain('/v1/auth/methods')
    expect(problems).toEqual([])
    await visitor.close()
  })

  test('unavailable listings never show a stale link, and retry recovers without a login', async ({ page, relay }) => {
    const { origin, publisher } = relay
    const url = origin + '/v1/admin/bundle'
    const { revision } = await (await fetch(url, { headers: admin })).json()
    const published = await fetch(url, {
      method: 'POST', body: new Uint8Array(publisher.bundle()),
      headers: { ...admin, 'If-Match': '"' + revision + '"', 'Content-Type': 'application/octet-stream' },
    })
    expect(published.status).toBe(201)
    const response = await page.goto(origin + '/download')
    expect(response?.status()).toBe(200)
    expect(response?.headers()['content-security-policy']).toContain("connect-src 'self'; frame-ancestors 'none'")
    expect((await fetch(origin + '/download/admin.js')).status).toBe(404)
    const links = page.getByRole('link')
    await expect(links).toHaveCount(2)
    await page.route(origin + '/v1/downloads', route => route.abort(), { times: 1 })
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await expect(page.getByRole('alert')).toContainText('检查网络')
    await expect(links).toHaveCount(0)
    const retry = page.getByRole('button', { name: '重试' })
    await retry.press('Enter')
    await expect(links).toHaveCount(2)
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await expect(links).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(links).toHaveCount(2)
  })
})
