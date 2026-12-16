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
  await bob.setViewportSize({ width: 320, height: 568 })
  await button(bob, '打开侧边栏').click()
  await button(bob, '设置').click()
  await button(bob, '个人偏好').click()
  const prompt = bob.getByLabel('个人提示词', { exact: true })
  await prompt.fill('窄屏下的未保存偏好')
  await expect(button(bob, '保存')).toBeInViewport({ ratio: 1 })

  // Leave the shared settings scrollport at the bottom, as on a phone with its keyboard open.
  await bob.setViewportSize({ width: 320, height: 260 })
  await button(bob, '恢复默认').click()
  await expect(button(bob, '取消')).toBeFocused()
  await expect(button(bob, '确认恢复')).toBeInViewport({ ratio: 1 })
  await bob.keyboard.press('Escape')
  await expect(prompt).toHaveValue('窄屏下的未保存偏好')
  await button(bob, '运行检查').click()
  await expect(button(bob, '一键检查')).toBeInViewport({ ratio: 1 })
  await bob.setViewportSize({ width: 320, height: 568 })
  await inspect(bob, '一键检查')
  await capture(bob, 'unregulated-mobile')
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})

test('personal preferences keep a local draft and never overwrite a newer tab silently', async ({ pair, browser }) => {
  const { alice, calls, errors } = pair
  const context = await browser.newContext({ locale: 'zh-CN', storageState: await alice.context().storageState() })
  try {
    const other = await context.newPage()
    other.on('pageerror', error => errors.push(error.message))
    await other.goto(alice.url())
    for (const page of [alice, other]) {
      await button(page, '打开运行检查').click()
      await button(page, '个人偏好').click()
      await expect(page.getByLabel('个人提示词', { exact: true })).toHaveValue('SPARK_TEST_PERSONAL')
    }
    const prompt = alice.getByLabel('个人提示词', { exact: true })
    const toggle = alice.getByRole('switch', { name: '启用个人模式' })
    const local = '保留在当前标签页的草稿'
    await prompt.fill(local)
    await toggle.click()
    await button(alice, '运行检查').click()
    await button(alice, '个人偏好').click()
    await expect(prompt).toHaveValue(local)
    await expect(toggle).not.toBeChecked()
    await expect(alice.getByText('保存后关闭', { exact: true })).toBeVisible()
    await expect(alice.getByText('未保存', { exact: true })).toBeVisible()
    const remote = other.getByLabel('个人提示词', { exact: true })
    await expect(remote).toHaveValue('SPARK_TEST_PERSONAL')
    await remote.fill('其他窗口的第一次保存')
    await button(other, '保存').click()
    await expect(other.getByText('已保存', { exact: true })).toBeVisible()
    const stale = alice.waitForResponse('**/spark/saveUnregulated')
    await button(alice, '保存').click()
    expect((await stale).status()).toBe(409)
    await expect(button(alice, '覆盖保存')).toBeVisible()
    await expect(prompt).toHaveValue(local)
    await button(alice, '放弃更改').click()
    await expect(prompt).toHaveValue('其他窗口的第一次保存')
    await expect(toggle).toBeChecked()
    await prompt.fill(local)
    await button(alice, '运行检查').click()
    await remote.fill('其他窗口的第二次保存')
    await button(other, '保存').click()
    await expect(other.getByText('已保存', { exact: true })).toBeVisible()
    await button(alice, '个人偏好').click()
    await expect(alice.getByRole('alert')).toContainText('其他窗口已更新偏好')
    await button(alice, '覆盖保存').click()
    await expect(alice.getByText('已保存', { exact: true })).toBeVisible()
    await button(other, '运行检查').click()
    await button(other, '个人偏好').click()
    await expect(remote).toHaveValue(local)
    expect(calls).toHaveLength(0)
    expect(errors).toEqual([])
  } finally { await context.close() }
})

test('preference writes remain pending across settings visits until their receipt arrives', async ({ pair }) => {
  const bob = await pair.openBob()
  await button(bob, '打开侧边栏').click()
  await button(bob, '设置').click()
  await button(bob, '个人偏好').click()
  const prompt = bob.getByLabel('个人提示词', { exact: true })
  await expect(prompt).toBeEnabled()
  const initial = await prompt.inputValue()
  const draft = '窄屏草稿'
  await prompt.fill(draft)
  await bob.getByRole('switch', { name: '启用个人模式' }).click()
  for (const method of ['saveUnregulated', 'resetUnregulated']) {
    const release = Promise.withResolvers<void>()
    const applied = Promise.withResolvers<number>()
    await bob.route('**/spark/' + method, async route => {
      const response = await route.fetch()
      applied.resolve(response.status())
      await release.promise
      await route.fulfill({ response })
    }, { times: 1 })
    const reset = method === 'resetUnregulated'
    try {
      if (reset) await button(bob, '恢复默认').click()
      await button(bob, reset ? '确认恢复' : '保存').click()
      expect(await applied.promise).toBe(200)
      await button(bob, '运行检查').click()
      await button(bob, '个人偏好').click()
      await expect(prompt).toHaveValue(draft)
      await expect(prompt).toBeDisabled()
      await expect(button(bob, '保存')).toBeDisabled()
      await expect(bob.getByText('正在保存…', { exact: true })).toBeVisible()
    } finally { release.resolve() }
    await expect(prompt).toBeEnabled()
    await expect(prompt).toHaveValue(reset ? initial : draft)
    await expect(bob.getByText(reset ? '已恢复默认' : '已保存', { exact: true })).toBeVisible()
  }
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})
