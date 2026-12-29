import { expect, test } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { createRelay } from '../../src/relay/index.ts'
import { connectMobile } from '../../src/shared/mobile-client.ts'
import { TeamClient } from '../../src/shared/team.ts'
import type { startDesktopStudio as StartDesktopStudio } from '../../src/studio/entry.ts'
import { startProvider } from '../provider.ts'
import { adminPassword, createAccount, loginPhone } from '../team-account.ts'

test('mobile workbench: desktop login, private session pages, archive, revoke and switch accounts', async ({ page }) => {
  const { startDesktopStudio }: { startDesktopStudio: typeof StartDesktopStudio } =
    await import(pathToFileURL(resolve('dist/src/studio/entry.js')).href)
  const home = mkdtempSync(join(tmpdir(), 'spark-mobile-'))
  const server = createRelay({ database: ':memory:', adminPassword }).listen(0, '127.0.0.1')
  let legacy: 'no-list' | 'no-presence' | undefined
  let claims = 0
  server.prependListener('request', req => {
    if (req.url === '/v1/devices') {
      if (legacy === 'no-list') req.url = '/v1/unavailable-on-legacy-relay'
      if (legacy === 'no-presence') delete req.headers['x-spark-device-presence']
    }
    if (req.url === '/v1/mobile/claim') claims++
  })
  await once(server, 'listening')
  const relay = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const model = await startProvider(call => JSON.stringify(call.messages).includes('Generate the session title')
    ? '讨论活动' : '初步方案：\n\n周五见面。')
  const desktop = await startDesktopStudio({
    home, relay, port: 0, env: {
      HOME: home, SPARK_BASE_URL: model.baseUrl, SPARK_MODEL: 'lab/model',
      SPARK_PERSONA: 'PRIVATE_PERSONA', SPARK_API_KEY: 'fixture-only-not-a-model-name',
    },
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const panel = page.locator('.spark-mobile')
  const retry = panel.getByRole('button', { name: '重试', exact: true })
  const devices = panel.getByRole('list', { name: '登录中的设备' }).getByRole('listitem')
  const presence = devices.locator('.spark-device-presence')
  const origin = new URL(desktop.url).origin
  const headers = { origin, 'X-Spark-Client': '1' }
  const retired = /手机连接|允许连接|关闭连接|断开并关闭|已关闭|已连接 \d+ 台手机|仅限同一账号/
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.name))
  async function user(handle: string) {
    const password = randomBytes(16).toString('hex')
    await createAccount(relay, { handle, displayName: '同名', password })
    const { token } = await loginPhone(relay, { handle, password })
    const identity = await fetch(relay + '/v1/session', {
      headers: { Authorization: 'Bearer ' + token, 'X-Spark-Platform': 'Android' },
    })
    expect(await identity.json()).toEqual({ handle })
    const phone = new TeamClient(relay, token)
    const list = async () => (await phone.mobile.computers()).computers
    async function login() {
      await page.locator('input[name=handle]').fill(handle)
      await page.locator('input[name=password]').fill(password)
      await button('登录').click()
      await expect(button('选择模型，当前 lab/model')).toBeVisible({ timeout: 45_000 })
    }
    async function connect() {
      await expect.poll(list).toHaveLength(1)
      return connectMobile(phone, (await list())[0].id)
    }
    async function signInMac(name: string | null) {
      const session = await new TeamClient(relay).login({ handle, password })
      await new TeamClient(relay, session.token).describeDesktop({ platform: 'Mac', name }, AbortSignal.timeout(5000))
    }
    return { login, list, connect, signInMac }
  }
  async function logout() {
    const result = await page.request.post(origin + '/spark/logout', { data: {}, headers })
    expect(result.status()).toBe(200)
    await expect(page.locator('input[name=handle]')).toBeVisible()
  }
  try {
    const first = await user('first')
    const second = await user('second')
    await page.goto(desktop.url)
    expect(await first.list()).toHaveLength(0)
    await first.login()
    let link = await first.connect()
    expect(await second.list()).toHaveLength(0)
    await button('1 台手机已连接').click()
    await expect(button('设备管理')).toHaveAttribute('aria-current', 'true')
    await expect(panel.getByRole('heading', { name: '设备管理' })).toBeVisible()
    await expect(button('手机连接')).toHaveCount(0)
    await expect(button('远程连接')).toHaveCount(0)
    await expect(button('复制链接')).toHaveCount(0)
    await expect(panel).not.toContainText(retired)
    await expect(panel.locator('.spark-mobile-state')).toHaveCount(0)
    await expect(panel).not.toContainText(/团队账号|中转|127\.0\.0\.1/)
    await expect(devices).toHaveCount(2)
    await expect(devices.first()).toContainText('本机')
    await expect(devices.last()).toContainText('Android 手机')
    await expect(presence).toHaveText(['在线', '在线'])
    await expect(panel.getByText('查看电脑编号')).toHaveCount(0)
    await expect(panel).not.toContainText(link.computerId.slice(0, 8))
    const state = await page.request.post(origin + '/spark/state', { data: {}, headers })
    const { mobile } = await state.json()
    expect(mobile).not.toHaveProperty('enabled')
    const ifMatch = mobile.revision
    const setMobile = (data: object) => page.request.post(origin + '/spark/setMobile', { data, headers })
    expect((await setMobile({ ifMatch, enabled: false })).status()).toBe(400)
    expect((await setMobile({ ifMatch, name: '旧请求', enabled: false })).status()).toBe(400)
    const overview = await link.call({ action: 'overview' })
    if (overview.action !== 'overview') throw new Error('missing catalog')
    expect(JSON.stringify(overview)).not.toMatch(/PRIVATE_PERSONA|fixture-only|127\.0\.0\.1|spark-mobile-/)
    const workspaceId = overview.defaultWorkspaceId!
    const modelId = overview.models.find(item => item.name === 'lab/model')!.id
    expect(overview.defaultModelId).toBe(modelId)
    const presetId = overview.presets.find(item => item.name === '标准模式')!.id
    expect(await link.call({ action: 'sessions', workspaceId })).toMatchObject({ sessions: [], total: 0 })
    const created = await link.call({ action: 'create', workspaceId, modelId, presetId })
    if (created.action !== 'create') throw new Error('creation failed')
    expect(created.session.modelId).toBe(modelId)
    const target = { workspaceId, sessionId: created.session.id }
    expect(await link.call({ action: 'history', ...target, workspaceId: 'wrong' })).toEqual({ action: 'error', code: 'not_found' })
    expect(await link.call({ action: 'selectModel', ...target, modelId: 'lab_model' }))
      .toMatchObject({ action: 'error', code: 'unavailable' })
    // A failed first model choice still leaves one recoverable target, not the desktop placeholder.
    await link.disconnect()
    link = await first.connect()
    expect(await link.call({ action: 'sessions', workspaceId, query: '新会话' }))
      .toMatchObject({ sessions: [{ id: target.sessionId }], total: 1 })
    // Invalid input is rejected locally before a request goes to the desktop.
    await expect(link.call({ action: 'send', ...target, text: 'dsh-session:outside' }))
      .rejects.toMatchObject({ status: 400, code: 'invalid_input' })
    expect(await link.call({ action: 'send', ...target, text: '活动时间？' })).toMatchObject({ action: 'send' })
    const history = async () => link.call({ action: 'history', ...target, limit: 1 })
    await expect.poll(history).toMatchObject({
      session: { running: false, outcome: 'completed' }, hasMore: true,
      messages: [{ role: 'assistant', text: '初步方案：\n\n周五见面。' }],
    })
    const latest = await history()
    if (latest.action !== 'history') throw new Error('missing answer')
    const previous = await link.call({ action: 'history', ...target, before: latest.messages[0].index })
    if (previous.action !== 'history') throw new Error('missing prompt')
    expect(previous).toMatchObject({ hasMore: false, messages: [{ role: 'user', text: '活动时间？' }] })
    expect(await link.call({ action: 'history', ...target, after: previous.messages[0].index }))
      .toMatchObject({ messages: latest.messages, hasMore: false })
    expect(await link.call({ action: 'sessions', workspaceId, query: '周五见面' })).toMatchObject({ total: 1 })
    expect(await link.call({ action: 'sessions', workspaceId, query: 'system-reminder' })).toMatchObject({ total: 0 })
    // Pin the older conversation last: registry order must outrank timestamps across pages.
    const draft = await link.call({ action: 'create', workspaceId, modelId, presetId })
    if (draft.action !== 'create') throw new Error('missing draft')
    const newer = { workspaceId, sessionId: draft.session.id }
    expect(await link.call({ action: 'pin', ...newer, pinned: true })).toMatchObject({ session: { pinned: true } })
    expect(await link.call({ action: 'pin', ...target, pinned: true })).toMatchObject({ session: { pinned: true } })
    expect(await link.call({ action: 'sessions', workspaceId, limit: 1 }))
      .toMatchObject({ sessions: [{ id: target.sessionId, pinned: true, modelId }], total: 2 })
    expect(await link.call({ action: 'sessions', workspaceId, limit: 1, offset: 1 }))
      .toMatchObject({ sessions: [{ id: newer.sessionId, pinned: true, title: '新会话' }], total: 2 })
    expect(await link.call({ action: 'sessions', workspaceId, offset: 2 })).toMatchObject({ sessions: [], total: 2 })
    expect(await link.call({ action: 'archive', ...target, archived: true }))
      .toMatchObject({ session: { pinned: false, archived: true } })
    expect(await link.call({ action: 'sessions', workspaceId, archived: true }))
      .toMatchObject({ sessions: [{ id: target.sessionId, pinned: false, archived: true }], total: 1 })
    expect(await link.call({ action: 'send', ...target, text: '归档后不能发送' })).toMatchObject({ action: 'error' })
    expect(await link.call({ action: 'archive', ...target, archived: false })).toMatchObject({ session: { archived: false } })
    expect(await link.call({ action: 'archive', ...newer, archived: true })).toMatchObject({ session: { archived: true } })

    if (process.env.SPARK_SHOTS) await page.screenshot({ path: join(process.env.SPARK_SHOTS, 'mobile-settings.png') })
    const name = page.getByLabel('电脑名称', { exact: true })
    const rename = button('保存名称')
    let changes = 0
    page.on('request', request => { if (new URL(request.url()).pathname === '/spark/setMobile') changes++ })
    await expect(rename).toBeDisabled()
    await expect(name).toHaveAccessibleDescription(/断开当前连接/)
    await name.fill('会议/室')
    await expect(name).toHaveAttribute('aria-invalid', 'true')
    await expect(panel.getByRole('alert')).toContainText('斜杠')
    await expect(rename).toBeDisabled()
    await name.press('Enter')
    await name.fill(' 会议室 ')
    await expect(panel.getByRole('alert')).toHaveCount(0)
    await expect(rename).toHaveAccessibleDescription(/断开当前连接/)
    expect(changes).toBe(0)
    await rename.click()
    await expect.poll(first.list).toMatchObject([{ name: '会议室' }])
    await expect(devices.first()).toContainText('会议室')
    expect(changes).toBe(1)
    await expect(link.pulse()).rejects.toMatchObject({ status: 410 })
    expect((await setMobile({ ifMatch, name: '过期名称' })).status()).toBe(409)
    const renamed = await first.connect()
    expect(renamed.computerId).not.toBe(link.computerId)
    const beforeLogout = await renamed.call({ action: 'watch' })
    if (beforeLogout.action !== 'watch') throw new Error('missing watch')
    const previousClaims = claims
    const interrupted = expect(renamed.call({ action: 'watch', cursor: beforeLogout.cursor, background: true }))
      .rejects.toMatchObject({ status: 410 })
    await expect.poll(() => claims).toBeGreaterThan(previousClaims)
    await Promise.all([logout(), interrupted])
    await expect.poll(first.list).toHaveLength(0)
    await expect(renamed.pulse()).rejects.toMatchObject({ status: 410 })

    // The next login uses the same native desktop profile. Neither the old
    // owner tag nor the other account's computer name can transfer.
    await second.login()
    const other = await second.connect()
    await button('1 台手机已连接').click()
    await expect(devices).toHaveCount(2)
    await expect(devices.first()).not.toContainText('会议室')
    expect(await other.call({ action: 'watch', cursor: beforeLogout.cursor, background: true }))
      .toMatchObject({ action: 'watch', reset: true, events: [] })
    expect(await other.call({ action: 'history', ...target })).toEqual({ action: 'error', code: 'not_found' })
    expect(await other.call({ action: 'send', ...target, text: '不能借用旧会话' })).toMatchObject({ action: 'error' })
    await logout()
    await expect.poll(second.list).toHaveLength(0)
    // Simulate a previous desktop version that saved the name but disabled phone access.
    const database = join(home, 'studio.sqlite')
    const old = new DatabaseSync(database)
    try {
      expect(old.prepare('UPDATE local_mobile_preferences SET enabled = 0 WHERE relay = ? AND owner = ?')
        .run(relay, 'first').changes).toBe(1)
    } finally { old.close() }
    await first.login()
    await expect.poll(first.list).toMatchObject([{ name: '会议室' }])
    await button('设置').click()
    await button('设备管理').click()
    await expect(name).toHaveValue('会议室')
    await expect(panel).not.toContainText(retired)
    await expect(devices.first()).toContainText('会议室')
    await button('模型').click()
    legacy = 'no-presence'
    await button('设备管理').click()
    await expect(presence).toHaveText(['在线', '状态未知'])
    await button('模型').click()
    legacy = 'no-list'
    await button('设备管理').click()
    await expect(panel).toContainText('升级服务后查看登录设备')
    await expect(devices).toHaveCount(0)
    await expect(retry).toHaveCount(0)
    const restored = await first.connect()
    await expect(name).toHaveAccessibleDescription(/断开当前连接/)
    await expect(panel).not.toContainText(retired)
    await button('模型').click()
    legacy = undefined
    let reads = 0
    const releaseRead = Promise.withResolvers<void>()
    await page.route('**/spark/signedDevices', async route => {
      expect(route.request().postDataJSON()).toEqual({})
      if (++reads === 1) return route.fulfill({ status: 503, json: { code: 'devices_unavailable' } })
      await releaseRead.promise
      await route.continue()
    }, { times: 2 })
    try {
      await button('设备管理').click()
      await expect(panel).toContainText('暂时无法获取登录设备')
      await expect(devices).toHaveCount(0)
      await name.fill('待确认的名称')
      await retry.click()
      await expect(panel).toContainText('正在获取登录设备')
      await expect.poll(() => reads).toBe(2)
      await expect(retry).toHaveCount(0)
      await expect(name).toBeFocused()
    } finally { releaseRead.resolve() }
    await expect(devices).toHaveCount(2)
    await expect(presence).toHaveText(['在线', '在线'])
    await expect(retry).toHaveCount(0)
    await expect(name).toHaveValue('待确认的名称')
    await expect(name).toBeFocused()
    await expect(name).toHaveAccessibleDescription(/断开当前连接/)
    expect(changes).toBe(1)
    expect(await restored.call({ action: 'sessions', workspaceId }))
      .toMatchObject({ sessions: [{ id: target.sessionId }], total: 1 })
    expect(await restored.call({ action: 'history', ...target })).toMatchObject({ messages: [...previous.messages, ...latest.messages] })
    expect(await restored.call({ action: 'rename', ...target, title: '活动备忘' }))
      .toMatchObject({ session: { id: target.sessionId, title: '活动备忘' } })
    await restored.disconnect()
    await expect(name).not.toHaveAccessibleDescription(/断开当前连接/)
    await expect(panel).not.toContainText(retired)
    await expect(devices).toHaveCount(2)
    await expect(devices.last()).toContainText('Android 手机')
    await expect(presence).toHaveText(['在线', '离线'])
    await name.fill('会议室电脑')
    await rename.click()
    await expect.poll(first.list).toMatchObject([{ name: '会议室电脑' }])
    const saved = new DatabaseSync(database, { readOnly: true })
    try {
      expect(saved.prepare('SELECT name, enabled FROM local_mobile_preferences WHERE relay = ? AND owner = ?')
        .get(relay, 'first')).toEqual({ name: '会议室电脑', enabled: 0 })
    } finally { saved.close() }
    await button('模型').click()
    const longName = 'Workstation-'.repeat(4)
    // Old relays can still return several desktops. Keep label and overflow coverage
    // without opening extra sessions against the current relay.
    await page.route('**/spark/signedDevices', async route => {
      const response = await route.fetch()
      const extra = ['书房', '书房', '书房（1）', null, 'Mac', longName]
        .map(name => ({ platform: 'Mac', name, current: false, online: false }))
      await route.fulfill({ response, json: [...await response.json(), ...extra] })
    }, { times: 1 })
    await first.list() // Back at the phone's computer picker, without connecting.
    await button('设备管理').click()
    await expect(devices.locator('.spark-grow')).toHaveText([
      '会议室电脑', 'Android 手机', '书房（2）', '书房（3）', '书房（1）', 'Mac（1）', 'Mac（2）', longName,
    ])
    await expect(presence).toHaveText(['在线', '在线', '离线', '离线', '离线', '离线', '离线', '离线'])
    await page.setViewportSize({ width: 900, height: 600 })
    expect(await devices.last().evaluate(row => row.scrollWidth <= row.clientWidth)).toBe(true)
    await first.signInMac('新电脑')
    await expect(page.locator('input[name=handle]')).toBeVisible()
    expect(await first.list()).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await desktop.close()
    await server[Symbol.asyncDispose]()
    model.close()
    rmSync(home, { force: true, recursive: true })
  }
})
