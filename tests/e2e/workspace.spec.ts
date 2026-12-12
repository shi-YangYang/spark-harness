import type { Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { test, expect } from './team-fixture.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page, label: string) => page.getByLabel(label, { exact: true })
const chat = (page: Page, text: string) => page.getByRole('log').getByText(text, { exact: true }).first()

async function navigate(page: Page, label: string) {
  if ((page.viewportSize()?.width ?? 0) < 600) await button(page, '打开侧边栏').click()
  await button(page, label).click()
}

async function register(page: Page, handle: string, name: string) {
  await navigate(page, '好友')
  await button(page, '注册账号').click()
  await field(page, '账号').fill(handle)
  await field(page, '昵称').fill(name)
  await field(page, '密码').fill('fixture-password')
  await button(page, '注册并登录').click()
  await expect(field(page, '好友账号')).toBeVisible()
}

async function send(page: Page, text: string) {
  await field(page, '消息').fill(text)
  await button(page, '发送').click()
}

async function personal(page: Page, prompt: string) {
  await page.locator('[data-composer-input="true"]').click()
  await page.keyboard.insertText(prompt)
  await button(page, '发送消息').click()
}

async function capture(page: Page, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  if (process.env.SPARK_SHOTS) {
    await page.screenshot({ path: join(process.env.SPARK_SHOTS, name + '.png'), animations: 'disabled' })
  }
}

test('two devices: official shell, friendship, private messages, manual and automatic answers, sharing, removal', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const bob = await pair.openBob()
  await expect(alice.getByRole('tree', { name: '会话' })).toBeVisible()
  await expect(button(alice, '添加工作区')).toBeVisible()
  await expect(button(alice, '自动化任务')).toBeVisible()
  await capture(alice, 'home')
  await Promise.all([register(alice, 'alice', '小栀'), register(bob, 'bob', '林屿')])
  await field(alice, '好友账号').fill('bob')
  await button(alice, '发送申请').click()
  await button(bob, '同意').click()
  await button(alice, '与 @bob 聊天').click()
  await button(bob, '与 @alice 聊天').click()
  await send(alice, '下午好，关于新版本有个问题。')
  await expect(chat(bob, '下午好，关于新版本有个问题。')).toBeVisible()
  expect(calls).toHaveLength(0)
  await button(alice, '问助手').click()
  await send(alice, '帮我整理一下讨论提纲。')
  await expect(button(bob, '让助手答复')).toBeVisible()
  expect(calls).toHaveLength(0)
  await button(bob, '让助手答复').click()
  await expect(chat(alice, '来自好友助手：已收到提问。')).toBeVisible()
  expect(calls).toHaveLength(1)
  expect(calls[0].tools ?? []).toHaveLength(0)
  await button(bob, '聊天设置').click()
  await field(bob, '自动答复').click()
  await button(bob, '确认开启').click()
  await expect(field(bob, '自动答复')).toHaveAttribute('aria-checked', 'true')
  await button(bob, '关闭').click()

  await button(alice, '新建会话').last().click()
  await personal(alice, '帮我拟一个短问题，确认下次会议日期。')
  await expect(alice.getByText('请帮我确认会议日期。', { exact: true }).first()).toBeVisible({ timeout: 45000 })
  await button(alice, '发给好友助手').click()
  await button(alice, '选择 @bob').click()
  await expect(field(alice, '消息')).toHaveValue('请帮我确认会议日期。')
  await expect(chat(bob, '请帮我确认会议日期。')).toHaveCount(0)
  expect(calls).toHaveLength(2)
  await button(alice, '发送').click()
  await expect(chat(alice, '周五下午见。')).toBeVisible()
  await expect(chat(bob, '周五下午见。')).toBeVisible()
  expect(calls).toHaveLength(3)
  expect(calls[1].tools?.length).toBeGreaterThan(0)
  expect(calls[2].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(calls[2].messages)).not.toContain('帮我拟一个短问题')
  expect(JSON.stringify(calls[2].messages)).not.toContain('SPARK_TEST_PERSONAL')
  const editor = await field(bob, '消息').boundingBox()
  const submit = await button(bob, '发送').boundingBox()
  expect(editor!.x).toBeGreaterThanOrEqual(12)
  expect(submit!.x + submit!.width).toBeLessThanOrEqual(bob.viewportSize()!.width - 12)
  await capture(alice, 'friends')
  await capture(bob, 'mobile')
  await button(alice, '聊天设置').click()
  await button(alice, '删除好友').click()
  await button(alice, '确认删除').click()
  await expect(chat(bob, '周五下午见。')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('native activity label uses the product name without changing quoted text', async ({ pair }) => {
  const { alice, errors } = pair
  const quote = '请保留原文：DeepSeek Harness、DSH、深度求索中。'
  const release = pair.holdReply()
  try {
    await personal(alice, quote)
    const active = alice.locator('[data-chat-running]:not([data-holding])')
    await expect(active).toContainText('spark-harness')
    await expect(active).not.toContainText('深度求索中')
    await expect(alice.getByText(quote, { exact: true }).last()).toBeVisible()
  } finally { release() }
  await expect(alice.getByText('请帮我确认会议日期。', { exact: true }).first()).toBeVisible()
  expect(errors).toEqual([])
})

test('native model discovery rejects remote HTTP and lists models on loopback', async ({ pair }) => {
  const { alice, errors } = pair
  const requests: string[] = []
  const service = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url)
    res.writeHead(req.headers.authorization === 'Bearer local-fixture' ? 200 : 401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'spark-loopback-model', object: 'model' }] }))
  }).listen(0, '127.0.0.1')
  await once(service, 'listening')
  try {
    await navigate(alice, '设置')
    await alice.getByText('模型', { exact: true }).first().click()
    await alice.getByText('添加模型提供商', { exact: true }).first().click()
    await alice.getByRole('tab', { name: '自定义模型 API' }).click()
    const form = alice.getByRole('tabpanel', { name: '自定义模型 API' })
    const endpoint = form.getByRole('textbox', { name: 'API 地址' })
    const getModels = form.getByRole('button', { name: '获取可用模型' })
    await endpoint.fill('http://models.invalid/v1')
    await getModels.click()
    await expect(form).toContainText('远程模型请使用 HTTPS')
    await endpoint.fill('http://127.0.0.1:' + (service.address() as AddressInfo).port + '/v1')
    await form.getByLabel('API 密钥', { exact: true }).fill('local-fixture')
    await getModels.click()
    await expect(alice.getByText('spark-loopback-model', { exact: true }).first()).toBeVisible()
    expect(requests).toEqual(['GET /v1/models'])
    expect(errors).toEqual([])
  } finally { await service[Symbol.asyncDispose]() }
})

test('native plugin management retains local tools and custom MCP without the vendor catalog', async ({ pair }) => {
  const { alice, errors } = pair
  await navigate(alice, '插件')
  await expect(button(alice, '添加插件')).toBeEnabled()
  for (const feature of ['子智能体', '网页搜索与获取', '终端', 'Agent 循环', '语音朗读', '语音输入']) {
    await expect(button(alice, '查看 ' + feature)).toBeVisible()
  }
  const unwanted = /DeepSeek|插件市场|Unregulated|dsh-token-dashboard|Token 用量/i
  await expect(alice.getByRole('listitem').filter({ hasText: unwanted })).toHaveCount(0)
  await capture(alice, 'plugins')
  await alice.getByRole('switch', { name: '启用 连接器' }).click()
  await alice.getByRole('tab', { name: '连接器' }).click()
  await expect(button(alice, '添加 MCP 服务器')).toBeVisible()
  await expect(alice.getByRole('heading', { name: '自定义 MCP 服务器' })).toBeVisible()
  await expect(alice.locator('[data-connectors] [data-connector]:visible')).toHaveCount(0)
  await alice.getByRole('tab', { name: '已安装' }).click()
  await button(alice, '查看 网页搜索与获取').click()
  await expect(alice.getByText('本机直接获取', { exact: true })).toBeVisible()
  await expect(alice.locator('body')).not.toContainText(/DeepSeek|插件市场/)
  await expect(alice.locator('a[href*="api-docs.deepseek.com"]')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('original workspace: native question, settings, session tools and local Token dashboard', async ({ pair }) => {
  const { alice, calls, errors, titleCalls } = pair
  await expect(button(alice, '插件')).toBeVisible()
  await expect(alice.locator('img[src="/spark.svg"]')).toBeVisible()
  await expect(alice.locator('img[src="/spark.png"]')).toBeVisible()
  await navigate(alice, '设置')
  await alice.getByText('模型', { exact: true }).first().click()
  await expect(alice.getByText('添加模型提供商', { exact: true })).toBeVisible()
  await expect(alice.locator('body')).not.toContainText(/DeepSeek Harness|DeepSeek API|插件市场/)
  await capture(alice, 'settings')
  await button(alice, '远程连接').click()
  const remote = alice.getByRole('region', { name: '远程连接', exact: true })
  await expect(remote).toContainText('当前地址无法用于跨设备登录')
  await expect(button(alice, '复制链接')).toBeVisible()
  await expect(alice.locator('body')).not.toContainText('DeepSeek Harness')
  await alice.keyboard.press('Escape')
  await personal(alice, '请帮我确认地点')
  await expect(alice.getByRole('heading', { name: '选择见面地点' })).toBeVisible({ timeout: 45000 })
  await alice.getByRole('radio', { name: '书店' }).click()
  await button(alice, '提交').click()
  await expect(alice.getByText('地点定在书店。', { exact: true }).first()).toBeVisible()
  await expect(alice.getByRole('tab', { name: '轨迹' })).toBeVisible()
  await expect(alice).toHaveTitle(/确认地点与安排.*spark-harness/)
  expect(titleCalls).toHaveLength(1)
  await expect(button(alice, '好的回答')).toBeVisible()
  await expect(alice.locator('body')).not.toContainText(/deepseek-harness|DeepSeek Harness/i)
  expect(calls[0].model).toBe('spark-demo')
  expect(calls).toHaveLength(2)
  expect(JSON.stringify(calls[0].messages)).toContain('SPARK_TEST_PERSONAL')
  const tools = calls[0].tools?.map(t => t.function.name)
  expect(tools).toContain('ask_user_question')
  expect(tools).toContain('plugin_manager')
  expect(tools).not.toContain('plugin_market')
  await capture(alice, 'conversation')
  await alice.getByRole('button', { name: /Token (用量|usage)/ }).first().click()
  const chinese = button(alice, '中文')
  await expect(chinese).toBeVisible()
  await chinese.click()
  await expect(chinese).toHaveAttribute('aria-pressed', 'true')
  await expect(alice.getByText('60', { exact: true }).first()).toBeVisible()
  const stats = await alice.evaluate(async () => (await fetch('/dsh-token-dashboard/stats')).json())
  expect(stats.requests).toBe(2)
  expect(stats.totals).toMatchObject({ uncachedInputTokens: 40, outputTokens: 14, cacheReadTokens: 6 })
  await capture(alice, 'usage')
  expect(errors).toEqual([])
})
