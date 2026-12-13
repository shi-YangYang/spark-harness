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
  await expect(panel.getByText('可读取', { exact: true })).toBeVisible()
  await expect(panel.getByText('当前默认模型', { exact: true })).toBeVisible()
  await expect(panel.getByText('已配置 · 未调用', { exact: true })).toBeVisible()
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
  await button(alice, '打开运行检查').click()
  const panel = alice.locator('.spark-inspection')
  const rows = panel.locator('ol[aria-label="检查日志"] > li')
  await expect(panel).toContainText('Web 工作台')
  await expect(panel).toContainText('不调用模型')
  await expect(panel).toContainText('暂无检查记录')
  await expect(alice.getByLabel('个人提示词', { exact: true })).toHaveCount(0)
  expect(probes).toBe(0)

  // Transport errors from outside the console never become a free-form log entry.
  await alice.route('**/spark/inspectRuntime', route => route.fulfill({
    status: 503, json: { message: 'DO_NOT_LOG_THIS' },
  }), { times: 1 })
  await button(alice, '一键检查').click()
  await expect(panel.getByRole('alert')).toContainText('无法完成检查')
  await inspect(alice, '重新检查')
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expect(panel).not.toContainText(/SPARK_TEST_PERSONAL|DO_NOT_LOG_THIS/)
  await expect(rows.first()).toBeVisible()
  await capture(alice, 'unregulated')
  await button(alice, '个人偏好').click()
  await expect(alice.getByLabel('个人提示词', { exact: true })).toHaveValue('SPARK_TEST_PERSONAL')
  await button(alice, '运行检查').click()
  await expect(rows.first()).toBeVisible()
  await button(alice, '清空日志').click()
  await button(alice, '取消').click()
  await expect(rows.first()).toBeVisible()
  await button(alice, '清空日志').click()
  await button(alice, '确认清空').click()
  await expect(panel).toContainText('暂无检查记录')
  await button(alice, '个人偏好').click()
  await expect(alice.getByLabel('个人提示词', { exact: true })).toHaveValue('SPARK_TEST_PERSONAL')
  expect(probes).toBe(2)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('Runtime status and action fit the native narrow settings sheet', async ({ pair }) => {
  const bob = await pair.openBob()
  await bob.emulateMedia({ colorScheme: 'dark' })
  await button(bob, '打开侧边栏').click()
  await button(bob, '设置').click()
  await button(bob, '运行检查').click()
  await inspect(bob, '一键检查')
  await capture(bob, 'unregulated-mobile')
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})
