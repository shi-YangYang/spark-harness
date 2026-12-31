import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { UpdateState } from '../../src/shared/studio.ts'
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
  await expect(panel.locator('time')).toHaveAttribute('datetime', new Date(data.time).toISOString())
  await expect(panel).not.toContainText(/Spark Harness 桌面|检查记录|检查日志|清空日志/)
  await expect(panel.getByRole('list')).toHaveCount(0)
  await expect(button(page, '重新检查')).toBeInViewport({ ratio: 1 })
  await expect(version).toBeHidden()
  await panel.getByText('查看版本详情').click()
  await expect(version).toBeVisible()
  await panel.getByText('查看版本详情').click()
  await expect(panel.getByText('可读取', { exact: true })).toBeVisible()
  await expect(panel.getByText('当前默认模型', { exact: true })).toBeVisible()
  await expect(panel.locator('.spark-inspection-model')).toHaveText('已配置')
  await expect(panel).not.toContainText('未调用')
  await expect(button(page, '去配置模型')).toHaveCount(0)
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
  // Transport errors must never expose server details.
  const finish = Promise.withResolvers<void>()
  await alice.route('**/spark/inspectRuntime', async route => {
    await finish.promise
    await route.fulfill({ status: 503, json: { message: 'DO_NOT_LOG_THIS' } })
  }, { times: 1 })
  expect(probes).toBe(0)
  try {
    await button(alice, '打开运行检查').click()
    await expect(panel).toContainText('正在检查本机与服务连接')
    await expect(panel).not.toContainText('调用模型')
    expect(calls).toHaveLength(0)
    await expect(panel.locator('time')).toHaveCount(0)
    await expect(alice.getByLabel('个人提示词', { exact: true })).toHaveCount(0)
    await expect(button(alice, '检查中…')).toBeDisabled()
    await expect.poll(() => probes).toBe(1)
    // Re-opening before completion shares the existing check, not a retry.
    await button(alice, '模型').click()
    await expect(alice.getByRole('region', { name: 'OpenCode Go', exact: true })).toBeVisible()
    await button(alice, '运行检查').click()
    await expect(button(alice, '检查中…')).toBeDisabled()
  } finally { finish.resolve() }
  await expect(panel.getByRole('alert')).toContainText('无法完成检查')
  await expect(panel.locator('time')).toHaveCount(0)
  await expect(panel).not.toContainText(/DO_NOT_LOG_THIS|检查日志|清空日志/)
  await expect(button(alice, '重新检查')).toBeEnabled()
  expect(probes).toBe(1)
  await inspect(alice, '重新检查')
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expect(panel).not.toContainText(/SPARK_TEST_PERSONAL|DO_NOT_LOG_THIS/)
  await expect(panel.locator('time')).toBeVisible()
  await capture(alice, 'unregulated')
  await button(alice, '模型').click()
  await expect(alice.getByRole('region', { name: 'OpenCode Go', exact: true })).toBeVisible()
  expect(probes).toBe(2)
  await inspect(alice, '运行检查')
  await expect(panel.locator('time')).toHaveCount(1)
  await button(alice, '模型').click()
  await expect(alice.getByRole('region', { name: 'OpenCode Go', exact: true })).toBeVisible()
  expect(probes).toBe(3)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('checking a configured model after a message reports configuration without another model call', async ({ pair }) => {
  const { alice, calls, errors } = pair
  await alice.locator('[data-composer-input="true"]').click()
  await alice.keyboard.insertText('帮忙整理会议议程')
  await button(alice, '发送消息').click()
  await expect(alice.getByText('请帮我确认会议日期。', { exact: true }).first()).toBeVisible()
  expect(calls).toHaveLength(1)
  await inspect(alice, '打开运行检查')
  expect(calls).toHaveLength(1)
  expect(errors).toEqual([])
})

test('the desktop computer-use switch defaults on and keeps an explicit off after restart', async ({ pair }) => {
  test.skip(!['darwin', 'win32'].includes(process.platform), 'The native control is platform gated')
  const toggle = async (page: Page) => {
    await button(page, '插件').click()
    const plugins = page.getByRole('navigation', { name: '插件导航' })
    await plugins.getByRole('button', { name: '自动电脑操作', exact: true }).click()
    const control = page.getByRole('switch', { name: '启用自动电脑操作', exact: true })
    await expect(control).toBeEnabled()
    return control
  }
  const control = await toggle(pair.alice)
  await expect(control).toBeChecked()
  await expect(pair.alice.getByRole('dialog')).toHaveCount(0)
  await control.click()
  await expect(control).not.toBeChecked()
  await expect(control).toBeEnabled()
  await expect(await toggle(await pair.restartAlice())).not.toBeChecked()
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})

test('Runtime status and action fit the native narrow settings sheet', async ({ pair }) => {
  const bob = await pair.openBob()
  let probes = 0
  bob.on('request', request => { if (new URL(request.url()).pathname === '/spark/inspectRuntime') probes++ })
  await bob.emulateMedia({ colorScheme: 'dark' })
  await bob.setViewportSize({ width: 320, height: 568 })
  await button(bob, '打开侧边栏').click()
  await button(bob, '设置').click()
  await button(bob, '模型').click()
  await expect(bob.getByRole('region', { name: 'OpenCode Go', exact: true })).toBeVisible()
  // Leave the shared settings scrollport at the bottom with little vertical space.
  await bob.setViewportSize({ width: 320, height: 260 })
  await button(bob, '添加模型提供商').scrollIntoViewIfNeeded()
  expect(probes).toBe(0)
  await inspect(bob, '运行检查')
  await bob.setViewportSize({ width: 320, height: 568 })
  await expect(bob.locator('.spark-inspection')).toContainText('可读取')
  expect(probes).toBe(1)
  await capture(bob, 'unregulated-mobile')
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})

test('settings has one Models entry, a navigation action for the config and only Spark versions', async ({ pair }) => {
  const { alice, calls, errors } = pair
  await button(alice, '设置').click()
  const settings = alice.locator('[data-shortcut-modal="settings"]')
  await expect(button(alice, '通用设置')).toHaveAttribute('aria-current', 'true')
  await expect(settings).not.toContainText(/版本与更新|当前版本：|个人偏好/)
  await expect(button(alice, '模型')).toHaveCount(1)
  await expect(button(alice, 'API')).toHaveCount(0)
  await expect(button(alice, '设备管理')).toHaveCount(1)
  await expect(button(alice, '远程连接')).toHaveCount(0)
  await expect(button(alice, '手机连接')).toHaveCount(0)
  await expect(button(alice, '个人偏好')).toHaveCount(0)
  await expect(button(alice, '打开配置文件')).toHaveCount(1)
  const open = settings.locator('nav').getByRole('button', { name: '打开配置文件' })
  await expect(open).toBeEnabled()
  await open.focus()
  await expect(open).toBeFocused()
  await expect(button(alice, '通用设置')).toHaveAttribute('aria-current', 'true')
  await button(alice, '模型').click()
  await expect(alice.getByRole('region', { name: 'OpenCode Go', exact: true })).toBeVisible()
  await expect(settings.getByRole('tab', { name: /订阅|自定义 API/ })).toHaveCount(0)
  await expect(settings.getByRole('button', { name: '添加模型提供商' })).toHaveCount(1)
  await expect(button(alice, '获取模型')).toBeVisible()
  await expect(button(alice, '测试连通性')).toBeVisible()
  await expect(settings.getByRole('heading', { name: '模型', exact: true })).toHaveCount(1)
  await expect(settings.getByText('高级设置', { exact: true })).toHaveCount(0)
  await expect(settings.getByText(/填入各提供商/)).toBeHidden()
  await expect(settings.getByRole('button', { name: /编辑 .*spark-model/ })).toHaveCount(0)
  await expect(settings.getByText('OpenCode Go', { exact: true })).toHaveCount(1)
  await capture(alice, 'settings-models')
  await expect(alice.getByText('添加模型提供商', { exact: true })).toBeVisible()
  await expect(button(alice, '模型')).toHaveAttribute('aria-current', 'true')
  await button(alice, '版本更新').click()
  await expect(settings).toContainText('当前版本 ')
  await expect(settings).toContainText('当前版本未启用在线更新，请联系管理员获取新版。')
  await expect(alice.locator('.spark-update-notice')).toHaveCount(0)
  await expect(button(alice, '检查更新')).toHaveCount(0)
  await expect(button(alice, '下载并安装')).toHaveCount(0)
  await expect(button(alice, '下载更新')).toHaveCount(0)

  // The test host has no Electron installer. Supply the states from the desktop bridge, not a second update UI.
  const current = { version: '1.2.3', mode: 'production' } as const
  const next = { id: '1'.repeat(64), version: '1.2.4' }
  const available = { ...next, size: 2097152, notes: '优化会话加载' }
  let updates: UpdateState = { ...current, status: 'available', available }
  await alice.route('**/spark/state', async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), updates } })
  })
  const refresh = () => alice.evaluate(() => window.dispatchEvent(new Event('spark:update')))
  const panel = settings.locator('.spark-updates')
  await refresh()
  await expect(panel.getByText('当前版本 1.2.3', { exact: true })).toBeVisible()
  await expect(panel.getByRole('heading', { name: '新版本 1.2.4' })).toBeVisible()
  await expect(panel).not.toContainText(/工作台|下载并安装|下次启动时生效/)
  await expect(button(alice, '下载更新')).toHaveCount(1)
  updates = { ...current, status: 'installing', available, progress: available.size / 2 }
  await refresh()
  await expect(panel.getByRole('progressbar')).toHaveJSProperty('position', 0.5)
  await expect(button(alice, '取消下载')).toBeVisible()
  updates = { ...current, status: 'pending', available, pending: next }
  await refresh()
  await expect(panel.getByRole('heading', { name: '新版本 1.2.4 已下载' })).toBeVisible()
  await expect(button(alice, '重启并安装')).toBeVisible()
  await expect(button(alice, '撤销更新')).toBeVisible()
  await expect(button(alice, '下载更新')).toHaveCount(0)
  await expect(panel).not.toContainText(/工作台|关闭并重新打开/)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})
