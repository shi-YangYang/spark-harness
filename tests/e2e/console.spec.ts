import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect } from './team-fixture.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function inspect(page: Page, trigger: string) {
  const pending = page.waitForResponse(r => new URL(r.url()).pathname === '/spark/inspectRuntime')
  await button(page, trigger).click()
  const result = await pending
  expect(result.status()).toBe(200)
  expect(result.request().postDataJSON()).toEqual({})
  const data = await result.json()
  expect(data).toMatchObject({ storage: 'readable', relay: 'healthy', team: 'signed-out', model: 'configured' })
  expect(JSON.stringify(data)).not.toMatch(/SPARK_TEST_PERSONAL|spark-demo|http:|token|prompt|account|password/i)
  const panel = page.locator('.spark-inspection')
  const version = panel.getByText('内置界面 ' + data.webVersion, { exact: false })
  await expect(panel.getByText('服务连接', { exact: true })).toBeVisible()
  await expect(button(page, '重新检查')).toBeInViewport({ ratio: 1 })
  await expect(version).toBeHidden()
  await panel.getByText('查看版本详情').click()
  await expect(version).toBeVisible()
  await panel.getByText('查看版本详情').click()
  await expect(panel.getByText('可读取', { exact: true })).toBeVisible()
  await expect(panel.getByText('当前默认模型', { exact: true })).toBeVisible()
  await expect(panel.getByText('已配置 · 未调用', { exact: true })).toBeVisible()
  await expect(button(page, '去配置 API')).toHaveCount(0)
  await expect(panel.getByText('未登录', { exact: true })).toBeVisible()
  const bounds = await panel.evaluate(e => {
    const area = e.getBoundingClientRect()
    return area.x >= 0 && area.right <= innerWidth + 1 && e.scrollWidth <= e.clientWidth + 1
  })
  expect(bounds).toBe(true)
}

async function capture(page: Page, file: string) {
  if (process.env.SPARK_SHOTS) {
    await page.screenshot({ path: join(process.env.SPARK_SHOTS, file + '.png'), animations: 'disabled' })
  }
}

test('Runtime checks are explicit, recoverable and separate from private preferences', async ({ pair }) => {
  const { alice, calls, errors } = pair
  let probes = 0
  alice.on('request', request => { if (new URL(request.url()).pathname === '/spark/inspectRuntime') probes++ })
  const panel = alice.locator('.spark-inspection')
  const rows = panel.locator('ol[aria-label="检查日志"] > li')
  // Transport errors from outside the console never become a free-form log entry.
  const finish = Promise.withResolvers<void>()
  await alice.route('**/spark/inspectRuntime', async route => {
    await finish.promise
    await route.fulfill({ status: 503, json: { message: 'DO_NOT_LOG_THIS' } })
  }, { times: 1 })
  expect(probes).toBe(0)
  try {
    await button(alice, '打开运行检查').click()
    await expect(panel).toContainText('Spark Harness 桌面')
    await expect(panel).toContainText('不调用模型')
    await expect(panel).toContainText('暂无检查记录')
    await expect(alice.getByLabel('个人提示词', { exact: true })).toHaveCount(0)
    await expect(button(alice, '检查中…')).toBeDisabled()
    await expect.poll(() => probes).toBe(1)
    // Re-opening before completion shares the existing check, not a retry.
    await button(alice, 'API').click()
    await expect(alice.getByRole('tab', { name: '订阅' })).toBeVisible()
    await button(alice, '运行检查').click()
    await expect(button(alice, '检查中…')).toBeDisabled()
  } finally { finish.resolve() }
  await expect(panel.getByRole('alert')).toContainText('无法完成检查')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('本机检查失败')
  await expect(panel).not.toContainText('DO_NOT_LOG_THIS')
  expect(probes).toBe(1)
  await inspect(alice, '重新检查')
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expect(panel).not.toContainText(/SPARK_TEST_PERSONAL|DO_NOT_LOG_THIS/)
  await expect(rows.first()).toBeVisible()
  await capture(alice, 'unregulated')
  await button(alice, 'API').click()
  await expect(alice.getByRole('tab', { name: '订阅' })).toBeVisible()
  expect(probes).toBe(2)
  await inspect(alice, '运行检查')
  await expect(rows).toHaveCount(3)
  await button(alice, '清空日志').click()
  await button(alice, '取消').click()
  await expect(rows.first()).toBeVisible()
  await button(alice, '清空日志').click()
  await button(alice, '确认清空').click()
  await expect(panel).toContainText('暂无检查记录')
  await button(alice, 'API').click()
  await expect(alice.getByRole('tab', { name: '订阅' })).toBeVisible()
  expect(probes).toBe(3)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('Runtime status and action fit the native narrow settings sheet', async ({ pair }) => {
  const bob = await pair.openBob()
  let probes = 0
  bob.on('request', request => { if (new URL(request.url()).pathname === '/spark/inspectRuntime') probes++ })
  await bob.emulateMedia({ colorScheme: 'dark' })
  await bob.setViewportSize({ width: 320, height: 568 })
  await button(bob, '打开侧边栏').click()
  await button(bob, '设置').click()
  await button(bob, 'API').click()
  await expect(bob.getByRole('tab', { name: '订阅' })).toBeVisible()
  // Leave the shared settings scrollport at the bottom with little vertical space.
  await bob.setViewportSize({ width: 320, height: 260 })
  await bob.getByText('高级设置', { exact: true }).scrollIntoViewIfNeeded()
  expect(probes).toBe(0)
  await inspect(bob, '运行检查')
  await bob.setViewportSize({ width: 320, height: 568 })
  await expect(bob.locator('.spark-inspection')).toContainText('可读取')
  expect(probes).toBe(1)
  await capture(bob, 'unregulated-mobile')
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})

test('settings has one API entry, a navigation action for the config and only Spark versions', async ({ pair }) => {
  const { alice, calls, errors } = pair
  await button(alice, '设置').click()
  const settings = alice.locator('[data-shortcut-modal="settings"]')
  await expect(button(alice, '通用设置')).toHaveAttribute('aria-current', 'true')
  await expect(settings).not.toContainText(/版本与更新|当前版本：|个人偏好/)
  await expect(button(alice, '模型')).toHaveCount(0)
  await expect(button(alice, '个人偏好')).toHaveCount(0)
  await expect(button(alice, '打开配置文件')).toHaveCount(1)
  const open = settings.locator('nav').getByRole('button', { name: '打开配置文件' })
  await expect(open).toBeEnabled()
  await open.focus()
  await expect(open).toBeFocused()
  await expect(button(alice, '通用设置')).toHaveAttribute('aria-current', 'true')
  await button(alice, 'API').click()
  await expect(alice.getByRole('tab', { name: '订阅' })).toHaveAttribute('aria-selected', 'true')
  await expect(alice.getByRole('tab', { name: '自定义 API' })).toBeVisible()
  const advanced = alice.getByText('高级设置', { exact: true })
  await advanced.press('Enter')
  await expect(alice.getByText('添加模型提供商', { exact: true })).toBeVisible()
  await expect(button(alice, 'API')).toHaveAttribute('aria-current', 'true')
  await button(alice, '版本更新').click()
  await expect(settings).toContainText('当前版本 ')
  await expect(settings).toContainText('在线更新未启用')
  await expect(alice.locator('.spark-update-notice')).toHaveCount(0)
  await expect(button(alice, '下载并安装')).toHaveCount(0)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})
