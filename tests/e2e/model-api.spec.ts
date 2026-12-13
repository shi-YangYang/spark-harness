import type { Page } from '@playwright/test'
import { join } from 'node:path'
import { test, expect } from './team-fixture.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true })
const key = (page: Page) => page.getByLabel('API 密钥', { exact: true })
const save = (page: Page) => button(page, '保存并设为默认').click()

async function openApi(page: Page) {
  page.setDefaultTimeout(12000)
  if (!await button(page, '设置').isVisible()) await button(page, '打开侧边栏').click()
  await button(page, '设置').click()
  await button(page, 'API').click()
  await expect(tab(page, '订阅')).toHaveAttribute('aria-selected', 'true')
}

async function capture(page: Page, label: string) {
  expect(await page.locator('.spark-api').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  if (process.env.SPARK_SHOTS) {
    await page.screenshot({ path: join(process.env.SPARK_SHOTS, label + '.png'), animations: 'disabled' })
  }
}

test('API setup follows the active key across tabs and opens subscriptions on mobile', async ({ browser, pair }) => {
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
    await expect(button(mobile, '配置 API')).toHaveCount(0)
    await mobile.keyboard.press('Escape')
    await expect(mobile.getByRole('dialog', { name: '导航' })).toBeHidden()
    await openApi(alice)
    const go = alice.getByRole('region', { name: 'OpenCode Go' })
    await go.getByRole('button', { name: '配置' }).click()
    await key(alice).fill('fixture-first')
    await save(alice)
    await go.getByRole('button', { name: '管理' }).click()
    await button(alice, '清除密钥').click()
    await button(alice, '确认清除').click()
    await expect(go).toContainText('缺少密钥')
    await alice.keyboard.press('Escape')
    await expect(button(alice, '配置 API')).toBeVisible()
    const shortcut = button(mobile, '配置 API')
    await expect(shortcut).toBeInViewport({ ratio: 1 })
    await expect(editor).toContainText(draft)
    await shortcut.press('Enter')
    await expect(tab(mobile, '订阅')).toHaveAttribute('aria-selected', 'true')
    await mobile.keyboard.press('Escape')
    await expect(editor).toContainText(draft)
    await mobile.locator('[data-sidebar-opener]').click()
    await expect(shortcut).toBeVisible()
    await expect(button(mobile, '打开运行检查')).toBeVisible()
    if (process.env.SPARK_SHOTS) {
      await mobile.screenshot({ path: join(process.env.SPARK_SHOTS, '22d-impl-shortcut.png') })
    }
    await button(mobile, '配置 API').click()
    await expect(tab(mobile, '订阅')).toHaveAttribute('aria-selected', 'true')
    const restore = mobile.getByRole('region', { name: 'OpenCode Go' })
    await restore.getByRole('button', { name: '配置' }).click()
    await key(mobile).fill('fixture-restored')
    await save(mobile)
    await expect(restore).toContainText('当前默认')
    await mobile.keyboard.press('Escape')
    await expect(tab(mobile, '订阅')).toBeHidden()
    await mobile.keyboard.press('Escape')
    await expect(shortcut).toHaveCount(0)
    await expect(editor).toContainText(draft)
    await expect(button(alice, '配置 API')).toHaveCount(0)
    await expect(button(alice, '打开运行检查')).toBeVisible()
    expect(calls).toHaveLength(0)
    expect(errors).toEqual([])
  } finally {
    await mobile.close()
  }
})

test('subscriptions use independent write-only credentials, detect stale edits and confirm removal', async ({ pair }) => {
  const { alice, calls, errors } = pair
  await openApi(alice)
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
  await expect(official).toContainText('缺少密钥')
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
  await openApi(page)
  await tab(page, '订阅').press('ArrowRight')
  await expect(tab(page, '自定义 API')).toHaveAttribute('aria-selected', 'true')
  await capture(page, '22b2-impl-custom')
  const address = page.getByLabel('API 地址', { exact: true })
  await address.fill('http://example.invalid/v1')
  await page.getByLabel('模型 ID', { exact: true }).fill('custom-mobile')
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
  await button(page, '添加自定义 API').click()
  await expect(address).toBeFocused()
  await address.fill(longUrl)
  await page.getByLabel('模型 ID', { exact: true }).fill('custom-extra')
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
  await page.getByLabel('模型 ID', { exact: true }).fill('custom-next')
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
