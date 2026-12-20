import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Page } from '@playwright/test'
import { join } from 'node:path'
import { test, expect } from './team-fixture.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true })
const edit = (page: Page) => page.locator('.spark-api-editor')
const key = (page: Page) => edit(page).getByLabel('API 密钥', { exact: true })
const goCard = (page: Page) => page.getByRole('region', { name: 'OpenCode Go', exact: true })
const save = (page: Page) => button(page, '保存并设为默认').click()

async function openModels(page: Page) {
  page.setDefaultTimeout(12000)
  if (!await button(page, '设置').isVisible()) await button(page, '打开侧边栏').click()
  await button(page, '设置').click()
  await button(page, '模型').click()
  await expect(goCard(page)).toBeVisible()
}

async function addCustom(page: Page) {
  await expect(tab(page, '自定义 API')).toHaveCount(0)
  await expect(button(page, '添加自定义 API')).toHaveCount(0)
  await button(page, '添加模型提供商').click()
  await tab(page, '自定义模型 API').click()
  await expect(edit(page).getByLabel('API 地址', { exact: true })).toBeFocused()
  await expect(page.getByRole('textbox', { name: 'Provider ID' })).toHaveCount(0)
}

async function capture(page: Page, label: string) {
  expect(await page.locator('.spark-api').evaluateAll(rows =>
    rows.length > 0 && rows.every(el => el.scrollWidth <= el.clientWidth))).toBe(true)
  if (process.env.SPARK_SHOTS) {
    await page.screenshot({ path: join(process.env.SPARK_SHOTS, label + '.png'), animations: 'disabled' })
  }
}

test('API setup follows the active key across tabs and opens the unified model list on mobile', async ({ browser, pair }) => {
  const { alice, calls, errors } = pair
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 }, locale: 'zh-CN', storageState: await alice.context().storageState(),
  })
  try {
    await mobile.goto(alice.url())
    await expect(button(mobile, '选择模型，当前 spark-demo')).toBeVisible()
    const editor = mobile.locator('[data-composer-input="true"]')
    const draft = '这是一条未发送的草稿'
    await editor.click()
    await mobile.keyboard.insertText(draft)
    await expect(editor).toContainText(draft)
    await button(mobile, '打开侧边栏').click()
    await expect(button(mobile, '打开运行检查')).toBeVisible()
    // The fixture's explicit local endpoint works without a key.
    await expect(button(mobile, '配置模型')).toHaveCount(0)
    await mobile.keyboard.press('Escape')
    await expect(mobile.getByRole('dialog', { name: '导航' })).toBeHidden()
    await openModels(alice)
    const go = alice.getByRole('region', { name: 'OpenCode Go' })
    await go.getByRole('button', { name: '配置' }).click()
    await key(alice).fill('fixture-first')
    await save(alice)
    await go.getByRole('button', { name: '管理' }).click()
    await button(alice, '清除密钥').click()
    await button(alice, '确认清除').click()
    await expect(go).toContainText('未配置')
    await alice.keyboard.press('Escape')
    await expect(button(alice, '配置模型')).toBeVisible()

    // The inspection shortcut takes the same dialog to Models, even in a short window.
    const requests: string[] = []
    alice.on('request', request => {
      const path = new URL(request.url()).pathname
      if (['/spark/inspectRuntime', '/spark/modelApi', '/spark/saveModelApi'].includes(path)) requests.push(path)
    })
    await alice.setViewportSize({ width: 1120, height: 460 })
    const inspection = alice.locator('.spark-inspection')
    const setup = button(alice, '去配置模型')
    await expect(setup).toHaveCount(0)
    await button(alice, '打开运行检查').click()
    await expect(inspection.getByText('未配置', { exact: true })).toBeVisible()
    await expect(inspection).toContainText('检查于')
    await setup.focus()
    await expect(setup).toBeInViewport({ ratio: 1 })
    await alice.keyboard.press('Enter')
    await expect(button(alice, '模型')).toHaveAttribute('aria-current', 'true')
    await expect(goCard(alice)).toBeVisible()
    await expect(alice.getByRole('heading', { name: '模型', exact: true })).toBeFocused()
    await expect(alice.locator('[data-shortcut-modal="settings"]')).toHaveCount(1)
    await button(alice, '运行检查').click()
    await expect(setup).toBeVisible()
    const shortcut = button(mobile, '配置模型')
    await expect(shortcut).toBeInViewport({ ratio: 1 })
    await expect(editor).toContainText(draft)
    await shortcut.press('Enter')
    await expect(goCard(mobile)).toBeVisible()
    await mobile.keyboard.press('Escape')
    await expect(editor).toContainText(draft)
    await mobile.locator('[data-sidebar-opener]').click()
    await expect(shortcut).toBeVisible()
    await expect(button(mobile, '打开运行检查')).toBeVisible()
    if (process.env.SPARK_SHOTS) {
      await mobile.screenshot({ path: join(process.env.SPARK_SHOTS, '22d-impl-shortcut.png') })
    }
    await button(mobile, '配置模型').click()
    await expect(goCard(mobile)).toBeVisible()
    const restore = mobile.getByRole('region', { name: 'OpenCode Go' })
    await restore.getByRole('button', { name: '配置' }).click()
    await key(mobile).fill('fixture-restored')
    await save(mobile)
    await expect(restore).toContainText('当前默认')
    await mobile.keyboard.press('Escape')
    await expect(goCard(mobile)).toBeHidden()
    await mobile.keyboard.press('Escape')
    await expect(shortcut).toHaveCount(0)
    await expect(editor).toContainText(draft)
    await expect(inspection).toContainText('配置已变，请重新检查')
    await expect(setup).toHaveCount(0)
    expect(requests).toEqual(['/spark/inspectRuntime', '/spark/modelApi', '/spark/inspectRuntime'])
    await alice.keyboard.press('Escape')
    await expect(button(alice, '配置模型')).toHaveCount(0)
    await expect(button(alice, '打开运行检查')).toBeVisible()
    expect(calls).toHaveLength(0)
    expect(errors).toEqual([])
  } finally {
    await mobile.close()
  }
})

test('a full custom chat endpoint needs an explicit correction and a new key', async ({ pair }) => {
  const { alice, modelBaseUrl, calls, errors } = pair
  await alice.setViewportSize({ width: 1120, height: 460 })
  await openModels(alice)
  await addCustom(alice)
  const address = edit(alice).getByLabel('API 地址', { exact: true })
  const model = edit(alice).getByLabel('模型 ID', { exact: true })
  await expect(address).toHaveAttribute('placeholder', '输入服务商提供的基础地址')
  const correct = button(alice, '使用基础地址')
  const submit = button(alice, '保存并设为默认')
  const editor = alice.locator('.spark-api-editor')
  let writes = 0
  alice.on('request', request => { if (new URL(request.url()).pathname === '/spark/saveModelApi') writes++ })
  const suffix = '/chat/completions'
  const base = 'https://Example.invalid/adapter/v1'
  for (const input of ['https://chat/completions', '/v1' + suffix, 'http://example.invalid' + suffix,
    'https://user:fixture-secret@example.invalid' + suffix, base + '?key=fixture-secret' + suffix,
    base + '#fixture-secret' + suffix, base + suffix + '/other']) {
    await address.fill(input)
    await expect(correct).toHaveCount(0)
    await expect(editor).not.toContainText('fixture-secret')
  }
  await address.fill(base + suffix)
  await model.fill('custom-desktop')
  await key(alice).fill('fixture-not-forwarded')
  await expect(submit).toBeDisabled()
  await key(alice).press('Enter')
  await expect(address).toHaveValue(base + suffix)
  await expect(key(alice)).toHaveValue('fixture-not-forwarded')
  await correct.press('Enter')
  await expect(address).toBeFocused()
  await expect(address).toHaveValue(base)
  await expect(model).toHaveValue('custom-desktop')
  await expect(key(alice)).toHaveValue('')
  await expect(editor).toContainText('密钥已清空')
  await key(alice).fill('fixture-another-address')
  await expect(editor).not.toContainText('密钥已清空')
  await address.fill(modelBaseUrl + suffix + '/')
  await expect(key(alice)).toHaveValue('')
  await expect(editor).toContainText('密钥已清空')
  await correct.click()
  await expect(address).toHaveValue(modelBaseUrl)
  await expect(correct).toHaveCount(0)
  expect(writes).toBe(0)
  await key(alice).fill('fixture-new-key')
  await save(alice)
  await expect(alice.getByRole('region', { name: modelBaseUrl, exact: true })).toContainText('当前默认')
  expect(writes).toBe(1)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('subscriptions use independent write-only credentials, detect stale edits and confirm removal', async ({ pair }) => {
  const { alice, calls, errors } = pair
  await openModels(alice)
  const go = alice.getByRole('region', { name: 'OpenCode Go', exact: true })
  const official = alice.getByRole('region', { name: 'DeepSeek 官方 API', exact: true })
  await expect(go).toBeVisible()
  await expect(official).toBeVisible()
  await capture(alice, '22b2-impl-subscriptions')
  await go.getByRole('button', { name: '配置' }).click()
  await key(alice).fill('fixture-abandoned')
  await official.getByRole('button', { name: '配置' }).click()
  await expect(key(alice)).toHaveValue('')
  await expect(official.getByRole('combobox', { name: '模型', exact: true })).toBeFocused()
  await official.getByRole('combobox', { name: '模型', exact: true }).selectOption('deepseek-v4-pro')
  await key(alice).fill('fixture-official')
  await key(alice).press('Enter')
  await expect(official).toContainText('当前默认')
  await expect(alice.getByText('默认模型：deepseek-v4-pro')).toBeVisible()
  await official.getByRole('button', { name: '管理' }).click()
  await expect(key(alice)).toHaveValue('')
  await button(alice, '清除密钥').click()
  const confirm = alice.getByRole('dialog', { name: '清除密钥？' })
  await confirm.getByRole('button', { name: '取消' }).click()
  await expect(official).toContainText('Spark 密钥')
  await button(alice, '清除密钥').click()
  await confirm.getByRole('button', { name: '确认清除' }).click()
  await expect(official).toContainText('未配置')
  await expect(official).not.toContainText('当前默认')
  await go.getByRole('button', { name: '配置' }).click()
  await key(alice).fill('fixture-go')
  await save(alice)
  await expect(go).toContainText('当前默认')

  // Simulate a second owner tab making a new choice before this one saves.
  const origin = new URL(alice.url()).origin
  const headers = { origin, 'x-spark-client': '1' }
  const view = await alice.request.post(origin + '/spark/modelApi', { headers, data: {} })
  const { revision } = await view.json()
  const change = await alice.request.post(origin + '/spark/saveModelApi', {
    headers, data: { kind: 'launch', ifMatch: revision },
  })
  expect(change.ok()).toBe(true)
  await go.getByRole('button', { name: '管理' }).click()
  await key(alice).fill('fixture-stale')
  await save(alice)
  await expect(go.getByRole('alert')).toContainText('其他窗口')
  await expect(key(alice)).toHaveValue('')
  await button(alice, '重新加载').click()
  await expect(alice.getByText('默认模型：spark-demo')).toBeVisible()
  await expect(alice.locator('.spark-api')).not.toContainText('fixture-')
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('mobile custom API resets the key on address changes and routes a new personal conversation', async ({ pair }) => {
  const { modelBaseUrl, calls, errors } = pair
  const page = await pair.openBob()
  await openModels(page)
  await addCustom(page)
  await capture(page, '22b2-impl-custom')
  const address = edit(page).getByLabel('API 地址', { exact: true })
  await address.fill('http://example.invalid/v1')
  await edit(page).getByLabel('模型 ID', { exact: true }).fill('custom-mobile')
  await key(page).fill('fixture-not-forwarded')
  await save(page)
  await expect(page.getByRole('alert')).toContainText('HTTPS')
  await expect(key(page)).toHaveValue('')
  await key(page).fill('fixture-unused')
  await address.fill(modelBaseUrl)
  await expect(key(page)).toHaveValue('')
  await key(page).fill('fixture-loopback')
  await save(page)
  const endpoint = page.getByRole('region', { name: modelBaseUrl, exact: true })
  await expect(endpoint).toContainText('当前默认')

  // Review an additional endpoint in a short viewport without losing its identity or the return focus.
  const longUrl = modelBaseUrl + '/' + 'x'.repeat(240) + '/v1'
  await button(page, '快速配置').click()
  await expect(address).toBeFocused()
  await address.fill(longUrl)
  await edit(page).getByLabel('模型 ID', { exact: true }).fill('custom-extra')
  await key(page).fill('fixture-extra')
  await save(page)
  const extra = page.getByRole('region', { name: longUrl, exact: true })
  await expect(extra).toContainText('当前默认')
  await page.setViewportSize({ width: 320, height: 300 })
  const manage = extra.getByRole('button', { name: '管理' })
  await manage.click()
  await button(page, '清除密钥').click()
  const confirm = page.getByRole('dialog', { name: '清除密钥？' })
  await expect(confirm.getByText(longUrl, { exact: true })).toBeVisible()
  await expect(confirm.getByRole('button', { name: '确认清除' })).toBeInViewport({ ratio: 1 })
  expect(await confirm.locator('.spark-scroll').evaluate(el =>
    el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight,
  )).toBe(true)
  await page.keyboard.press('Escape')
  await expect(button(page, '清除密钥')).toBeFocused()
  await button(page, '取消').click()
  await expect(manage).toBeFocused()
  await page.setViewportSize({ width: 390, height: 860 })
  await endpoint.getByRole('button', { name: '管理' }).click()
  await endpoint.getByRole('combobox', { name: '模型', exact: true }).selectOption('')
  await edit(page).getByLabel('模型 ID', { exact: true }).fill('custom-next')
  await save(page)
  await expect(page.getByText('默认模型：custom-next')).toBeVisible()
  await expect(endpoint).toContainText('2 个模型')
  await capture(page, '22b2-impl-stored')
  await page.keyboard.press('Escape')
  if (!await button(page, '新建会话').last().isVisible()) await button(page, '打开侧边栏').click()
  await button(page, '新建会话').last().click()
  await page.locator('[data-composer-input="true"]').click()
  await page.keyboard.insertText('核对会话选择')
  await button(page, '发送消息').click()
  await expect(page.getByText('请帮我确认会议日期。', { exact: true }).first()).toBeVisible()
  expect(calls.map(call => call.model)).toEqual(['custom-next'])
  expect(errors).toEqual([])
})

test('startup configuration exposes checks directly, including an inherited Go key, without automatic calls', async ({ pair }) => {
  const { alice, calls, errors } = pair
  // Project an inherited choice onto this isolated, keyless local launcher.
  // The actual test uses its fixed loopback gateway, never the public Go service.
  await alice.route('**/spark/modelApi', async route => {
    const response = await route.fetch()
    const state = await response.json()
    await route.fulfill({ json: { ...state, launch: { ...state.launch, go: true, source: 'dsh' } } })
  })
  await openModels(alice)
  const go = goCard(alice)
  await expect(go).toContainText('本机 DSH')
  await expect(go).toContainText('当前默认')
  await expect(go).not.toContainText(/未配置|缺少密钥|另设密钥/)
  await expect(go).toContainText('可能产生少量费用')
  await go.getByRole('button', { name: '获取模型' }).click()
  await expect(go.getByRole('alert')).toContainText('不支持获取模型')
  expect(calls).toHaveLength(0)
  await go.getByRole('button', { name: '测试连通性' }).click()
  await expect(go).toContainText('连接成功 · spark-demo')
  expect(calls).toEqual([{ model: 'spark-demo', messages: [{ role: 'user', content: 'Reply OK' }],
    stream: false, max_tokens: 8 }])
  const picker = go.getByRole('combobox', { name: '模型', exact: true })
  await picker.selectOption('')
  await go.getByLabel('模型 ID', { exact: true }).fill('manual-not-yet-tested')
  await expect(go.getByRole('button', { name: '设为默认', exact: true })).toBeDisabled()
  await go.getByRole('button', { name: '取消' }).click()
  await expect(picker).toHaveCount(0)
  await expect(go).not.toContainText('连接成功')
  await capture(alice, 'models-inherited')
  await go.getByRole('button', { name: '管理' }).click()
  await expect(go.getByLabel('配置来源')).toHaveValue('spark-model')
  await go.getByLabel('配置来源').selectOption({ label: '手动输入密钥' })
  await expect(key(alice)).toHaveValue('')
  await expect(go.getByRole('button', { name: '测试连通性' })).toBeDisabled()
  await key(alice).fill('fixture-discarded')
  await go.getByLabel('配置来源').selectOption({ label: '本机 DSH' })
  await expect(key(alice)).toHaveCount(0)
  await expect(go).not.toContainText('连接成功')
  expect(calls).toHaveLength(1)
  expect(errors).toEqual([])
})

test('custom setup fetches selectable models, tests only the selected ID and ignores stale results', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const wait = Promise.withResolvers<void>()
  const seen: string[] = []
  const service = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer fixture-fresh') return res.writeHead(401).end('private fixture-fresh')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    res.setHeader('content-type', 'application/json')
    if (req.method === 'GET' && req.url === '/v1/models') {
      seen.push('GET')
      return res.end(JSON.stringify({ data: [{ id: 'alpha' }, { id: 'alpha' }, { id: 'beta' },
        { id: 'fixture-fresh' }, { id: 'invalid\nmodel' }] }))
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end()
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    seen.push('POST ' + body.model)
    if (body.model === 'beta') await wait.promise
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'fixture-not-shown' } }] }))
  }).listen(0, '127.0.0.1')
  await once(service, 'listening')
  const baseUrl = 'http://127.0.0.1:' + (service.address() as AddressInfo).port + '/v1'
  try {
    await openModels(alice)
    await addCustom(alice)
    const editor = edit(alice)
    await key(alice).fill('fixture-cancelled')
    await editor.getByRole('button', { name: '取消' }).click()
    await expect(editor).toHaveCount(0)
    await button(alice, '快速配置').click()
    await expect(key(alice)).toHaveValue('')
    const list = editor.getByRole('button', { name: '获取模型' })
    const probe = editor.getByRole('button', { name: '测试连通性' })
    const select = editor.getByRole('combobox', { name: '模型', exact: true })
    await editor.getByLabel('API 地址', { exact: true }).fill(baseUrl)
    await key(alice).fill('fixture-wrong')
    await list.click()
    await expect(editor.getByRole('alert')).toContainText('认证失败')
    await expect(editor).not.toContainText('private')
    await key(alice).fill('fixture-fresh')
    await expect(editor.getByRole('alert')).toHaveCount(0)
    await list.click()
    await expect(editor).toContainText('已获取 2 个模型')
    await expect(select.locator('option')).toHaveText(['alpha', 'beta', '手动输入模型 ID'])
    await expect(select).toHaveValue('alpha')
    await expect(editor.getByLabel('模型 ID', { exact: true })).toHaveCount(0)
    expect(seen).toEqual(['GET'])
    await select.selectOption('beta')
    await probe.click()
    await expect(editor.getByRole('button', { name: '测试中…' })).toBeDisabled()
    await expect.poll(() => seen).toEqual(['GET', 'POST beta'])
    await select.selectOption('alpha')
    wait.resolve()
    await probe.click()
    await expect(editor).toContainText('连接成功 · alpha')
    await expect(editor).not.toContainText(/fixture-|成功 · beta/)
    await expect(alice.getByText('默认模型：spark-demo')).toBeVisible()
    expect(seen).toEqual(['GET', 'POST beta', 'POST alpha'])
    await capture(alice, 'models-custom-checked')
    await save(alice)
    const endpoint = alice.getByRole('region', { name: baseUrl, exact: true })
    await expect(endpoint).toContainText('当前默认')
    await expect(editor).toHaveCount(0)
    await expect(alice.getByText('默认模型：alpha')).toBeVisible()
    await endpoint.getByRole('button', { name: '获取模型' }).click()
    await endpoint.getByRole('combobox', { name: '模型', exact: true }).selectOption('beta')
    await endpoint.getByRole('button', { name: '测试连通性' }).click()
    await expect(endpoint).toContainText('连接成功 · beta')
    await expect(alice.getByText('默认模型：alpha')).toBeVisible()
    expect(seen).toEqual(['GET', 'POST beta', 'POST alpha', 'GET', 'POST beta'])
    await endpoint.getByRole('button', { name: '设为默认', exact: true }).click()
    await expect(alice.getByText('默认模型：beta')).toBeVisible()
    expect(calls).toHaveLength(0)
    expect(errors).toEqual([])
  } finally {
    wait.resolve()
    service.close()
    service.closeAllConnections()
  }
})
