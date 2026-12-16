import { createHash } from 'node:crypto'
import type { Page } from '@playwright/test'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import type { StudioApi } from '../../src/shared/studio.ts'
import { usageReport } from '../../src/plugins/usage-report.ts'
import { test, expect } from './team-fixture.ts'
import { presetTurn, selectPreset } from './preset-chat.ts'
import { pathToFileURL } from 'node:url'
const vendor = resolve('vendor/dsh-unregulated')
const loadVendor = (file: string) => import(pathToFileURL(join(vendor, file)).href)
const identity = await loadVendor('lib/prompt-format.js') as { peelChatmlEnvelope: (text: string) => string; escapeDshInterpolation: (text: string) => string }
const bundledPrompt = identity.escapeDshInterpolation(identity.peelChatmlEnvelope(await readFile(join(vendor, 'prompts/unregulated.md'), 'utf8')))

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page, label: string) => page.getByLabel(label, { exact: true })
const chat = (page: Page, text: string) => page.getByRole('log').getByText(text, { exact: true }).first()

async function navigate(page: Page, label: string) {
  // The mobile settings sheet returns to the open drawer, unlike full-screen panels.
  if ((page.viewportSize()?.width ?? 0) < 600 && !await button(page, '收起侧边栏').isVisible()) {
    await button(page, '打开侧边栏').click()
  }
  await button(page, label).click()
}

async function register(page: Page, handle: string, name: string) {
  await navigate(page, '好友')
  await button(page, '注册账号').click()
  await field(page, '账号').fill(handle)
  await finishRegistration(page, name)
}

async function finishRegistration(page: Page, name: string) {
  await field(page, '昵称').fill(name)
  await field(page, '密码').fill('fixture-password')
  await button(page, '注册并登录').click()
  await expect(button(page, '添加好友')).toBeVisible()
}

async function connect(sender: Page, recipient: Page, handle: string) {
  await button(sender, '添加好友').click()
  await field(sender, '好友账号').fill('@' + handle.toUpperCase())
  await button(sender, '发送申请').click()
  const sent = sender.getByRole('dialog', { name: '好友申请' })
  await expect(sent.getByRole('tab', { name: '已发送' })).toHaveAttribute('aria-selected', 'true')
  await expect(sent.getByRole('tabpanel')).toContainText('@' + handle)
  await expect(sent.getByRole('status')).toBeFocused()
  await sender.keyboard.press('Enter')
  await expect(sent.getByRole('button', { name: '撤回' })).toBeVisible()
  await sent.getByRole('button', { name: '关闭' }).click()
  await button(recipient, '好友申请').click()
  const received = recipient.getByRole('dialog', { name: '好友申请' })
  await received.getByRole('button', { name: '同意' }).click()
  await expect(received.getByRole('status')).toContainText('已添加好友')
  await expect(received.getByRole('status')).toBeFocused()
  await received.getByRole('tab', { name: '已发送' }).click()
  await expect(received.getByRole('status')).toHaveCount(0)
  await received.getByRole('button', { name: '关闭' }).click()
}

async function send(page: Page, text: string) {
  await field(page, '消息').fill(text)
  await button(page, '发送消息').click()
}

const agentEntry = (page: Page, handle: string) => button(page, '打开 @' + handle + ' 的 Agent 聊天')
const access = (page: Page) => page.getByRole('switch', { name: '允许对方完全访问我的 Agent' })

async function grant(page: Page) {
  await button(page, '聊天设置').click()
  const dialog = page.getByRole('dialog', { name: '聊天设置' })
  await expect(dialog.getByRole('switch')).toHaveCount(1)
  await expect(access(page)).not.toBeChecked()
  await access(page).click()
  await expect(access(page)).toBeChecked()
  await expect(dialog).toContainText('已在本机开启')
  await dialog.getByRole('button', { name: '关闭' }).click()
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

async function openPreferences(page: Page) {
  await navigate(page, '设置')
  await button(page, '个人偏好').click()
  await expect(field(page, '个人提示词')).toBeVisible()
}

async function savePreferences(page: Page) {
  await button(page, '保存').click()
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
}

const privateContent = /SPARK_TEST_PERSONAL|请帮我确认地点|书店|确认地点与安排|周五下午见|写会议摘要|帮我整理|spark-ui-/

async function openUsage(page: Page, channel: 'personal' | 'peer', requests = 2) {
  const report = page.waitForResponse(r => new URL(r.url()).pathname === '/spark/usage'
    && r.request().postDataJSON().channel === channel)
  await navigate(page, 'Token 用量')
  const region = page.getByRole('region', { name: 'Token 用量' })
  if (channel === 'peer') await region.getByRole('tab', { name: '好友任务' }).click()
  const response = await report
  expect(response.status()).toBe(200)
  const stats = await response.json()
  expect(stats.totals).toMatchObject({
    requests, uncachedInputTokens: 20 * requests, outputTokens: 7 * requests, cacheReadTokens: 3 * requests, cacheWriteTokens: 0,
  })
  expect(stats.sessions).toHaveLength(1)
  expect(stats.recent).toHaveLength(requests)
  expect(JSON.stringify(stats)).not.toMatch(privateContent)
  await expect(region.getByText(String(30 * requests), { exact: true }).first()).toBeVisible()
  await expect(region).toContainText('spark-demo')
  return region
}

test('personal preferences use the configured model server, can be disabled and reset to the environment', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const style = '先给出结论，再用简短的清单列出需要我确认的事项。'
  const template = style + '\n涉及模型能力时，请注明当前模型：{{model}}。'
  await openPreferences(alice)
  const toggle = field(alice, '启用个人模式')
  const prompt = field(alice, '个人提示词')
  await expect(toggle).toBeChecked()
  await expect(prompt).toHaveValue('SPARK_TEST_PERSONAL')
  await prompt.fill(template)
  await savePreferences(alice)
  await capture(alice, 'preferences')
  await alice.keyboard.press('Escape')
  await button(alice, '新建会话').last().click()
  await personal(alice, '帮我准备一个问题。')
  await expect(alice.getByText('请帮我确认会议日期。', { exact: true }).first()).toBeVisible()
  expect(calls[0].model).toBe('spark-demo')
  expect(calls[0].tools?.length).toBeGreaterThan(0)
  expect(JSON.stringify(calls[0].messages)).toContain(style)
  expect(JSON.stringify(calls[0].messages)).toContain('当前模型：spark-demo。')
  expect(JSON.stringify(calls[0].messages)).not.toContain('SPARK_TEST_PERSONAL')
  await openPreferences(alice)
  await expect(prompt).toHaveValue(template)
  await toggle.click()
  await savePreferences(alice)
  await alice.keyboard.press('Escape')
  await button(alice, '新建会话').last().click()
  await personal(alice, '再拟一个问题。')
  await expect.poll(() => calls.length).toBe(2)
  expect(JSON.stringify(calls[1].messages)).not.toContain(style)
  expect(JSON.stringify(calls[1].messages)).not.toContain('SPARK_TEST_PERSONAL')
  await openPreferences(alice)
  await expect(toggle).not.toBeChecked()
  await button(alice, '恢复默认').click()
  await button(alice, '确认恢复').click()
  await expect(prompt).toHaveValue('SPARK_TEST_PERSONAL')
  await expect(toggle).toBeChecked()
  expect(errors).toEqual([])
})

test('native presets honor personal mode without changing tools or unrelated sections', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const presets = [
    { name: '聊天模式', tool: 'web_fetch' },
    { name: '极简模式', tool: 'read_image' },
  ]
  const prefix = '你是 spark-harness 个人助手。'
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  let minimalSections: string | undefined
  const toolSets = new Map<string, string[]>()
  for (const enabled of [true, false]) {
    if (!enabled) {
      await openPreferences(alice)
      await field(alice, '启用个人模式').click()
      await savePreferences(alice)
      await alice.keyboard.press('Escape')
    }
    for (const { name, tool } of presets) {
      const index = calls.length
      if (index) await button(alice, '新建会话').last().click()
      await selectPreset(alice, name, 'spark-demo')
      await presetTurn(alice, '给我一个简短示例 ' + (index + 1), '请帮我确认会议日期。')
      const request = calls[index]
      expect(request.model).toBe('spark-demo')
      const system = request.messages.filter(m => m.role === 'system').map(m => m.content)
      expect(system).toHaveLength(1)
      const expected = bundledPrompt + '\n\n' + (enabled ? prefix + '\nSPARK_TEST_PERSONAL' : prefix)
      const actual = String(system[0])
      if (name === '聊天模式') {
        expect(hash(actual)).toBe(hash(expected))
      } else {
        // The shipped minimal preset keeps native sections after the common personal prefix.
        expect(actual.startsWith(expected + '\n\n')).toBe(true)
        expect(actual.split(bundledPrompt).length - 1).toBe(1)
        expect(actual.split(prefix).length - 1).toBe(1)
        expect(actual.split('SPARK_TEST_PERSONAL').length - 1).toBe(enabled ? 1 : 0)
        const sections = actual.slice(expected.length + 2)
        expect(sections.trim().length).toBeGreaterThan(0)
        if (enabled) minimalSections = hash(sections)
        else expect(hash(sections)).toBe(minimalSections)
      }
      const tools = request.tools?.map(t => t.function.name).sort() ?? []
      expect(tools).toContain(tool)
      if (enabled) toolSets.set(name, tools)
      else expect(tools).toEqual(toolSets.get(name))
    }
  }
  expect(calls).toHaveLength(4)
  expect(errors).toEqual([])
})

test('two devices: official shell, direct Agent chat, native tools, sharing and removal', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const bob = await pair.openBob()
  await expect(alice.getByRole('tree', { name: '会话' })).toBeVisible()
  await expect(button(alice, '添加工作区')).toBeVisible()
  await expect(button(alice, '自动化任务')).toBeVisible()
  await capture(alice, 'home')
  const privateStyle = '写会议摘要时，用三句话概括本次讨论的重点。'
  await openPreferences(bob)
  await expect(field(bob, '启用个人模式')).not.toBeChecked()
  await field(bob, '启用个人模式').click()
  await field(bob, '个人提示词').fill(privateStyle)
  await savePreferences(bob)
  await capture(bob, 'preferences-mobile')
  await bob.keyboard.press('Escape')
  await expect(button(bob, '收起侧边栏')).toBeVisible()
  await navigate(bob, '好友')
  await field(bob, '账号').fill('bob')
  await field(bob, '密码').fill('login-only')
  await button(bob, '注册账号').click()
  await expect(field(bob, '账号')).toHaveValue('bob')
  await expect(field(bob, '密码')).toHaveValue('')
  await field(bob, '密码').fill('register-only')
  await field(bob, '邀请码').fill('invite-only')
  await button(bob, '返回登录').click()
  await expect(field(bob, '账号')).toHaveValue('bob')
  await expect(field(bob, '密码')).toHaveValue('')
  await button(bob, '注册账号').click()
  await expect(field(bob, '邀请码')).toHaveValue('')
  await Promise.all([register(alice, 'alice', '小栀'), finishRegistration(bob, '林屿')])
  await expect(field(alice, '好友账号')).toHaveCount(0)
  await button(alice, '我的账号').click()
  await button(alice, '退出登录').click()
  await button(alice, '取消').click()
  await alice.getByRole('dialog', { name: '我的账号' }).getByRole('button', { name: '关闭' }).click()
  await connect(alice, bob, 'bob')
  await agentEntry(alice, 'bob').click()
  await agentEntry(bob, 'alice').click()
  await expect(alice.locator('.spark-chat').getByRole('tab')).toHaveCount(0)
  await expect(bob.locator('.spark-chat').getByRole('tab')).toHaveCount(0)
  await expect(field(alice, '消息')).toBeDisabled()
  await expect(field(bob, '消息')).toBeDisabled()
  await grant(bob)
  await expect(field(alice, '消息')).toBeEnabled()
  await expect(field(bob, '消息')).toBeDisabled()
  expect(calls).toHaveLength(0)
  const prompt = '帮我读取 brief.txt。'
  const note = 'BOB_WORKSPACE_NOTE'
  await writeFile(join(pair.bobWorkspace, 'brief.txt'), note)
  pair.replies.push({ tool: 'read', args: { file_path: 'brief.txt' } }, '已读取便签。')

  // Replacing an in-flight task must not let its late receipt clear the shared text.
  const release = Promise.withResolvers<void>()
  await alice.route('**/spark/send', async route => {
    const response = await route.fetch()
    await release.promise
    await route.fulfill({ response })
  }, { times: 1 })
  const updatedStyle = '更新后的个人习惯：先列日期，再写行动。'
  try {
    await send(alice, prompt)
    await expect(chat(alice, '已读取便签。')).toBeVisible()
    await expect(alice.getByRole('log')).not.toContainText(note)
    await expect(field(bob, '消息')).toBeDisabled()
    await expect(chat(bob, '已读取便签。')).toBeVisible()
    const authors = (page: Page) => page.getByRole('log').getByRole('article').evaluateAll(
      rows => rows.map(row => row.getAttribute('aria-label')))
    expect(await authors(alice)).toEqual(['我', '@bob 的 Agent'])
    expect(await authors(bob)).toEqual(['@alice', '我的 Agent'])
    expect(calls).toHaveLength(2)
    expect(calls[0].tools?.map(t => t.function.name)).toContain('read')
    expect(calls[0].tools?.map(t => t.function.name)).not.toContain('ask_friend_agent')
    expect(JSON.stringify(calls[0].messages)).toContain(privateStyle)
    expect(calls[0].messages).toContainEqual({ role: 'user', content: [{ type: 'text', text: prompt }] })
    expect(calls[0].messages.filter(m => m.role === 'system').map(m => m.content).join('\n')).toContain('当前发言人：好友 @alice')
    expect(JSON.stringify(calls[0].messages)).not.toContain('来自好友 @alice 的任务')
    expect(calls[1].messages.some(m => m.role === 'tool' && JSON.stringify(m.content).includes(note))).toBe(true)
    await openPreferences(bob)
    await field(bob, '个人提示词').fill(updatedStyle)
    await savePreferences(bob)
    await bob.keyboard.press('Escape')
    await navigate(bob, '好友')

    await button(alice, '新建会话').last().click()
    await personal(alice, '帮我拟一个短问题，确认下次会议日期。')
    await expect(alice.getByText('请帮我确认会议日期。', { exact: true }).first()).toBeVisible({ timeout: 45000 })
    await button(alice, '发给好友 Agent').click()
    await button(alice, '选择 @bob').click()
    await expect(alice.getByRole('dialog', { name: '发给好友 Agent' })).toContainText('不会撤回正在发送的消息')
    await button(alice, '替换草稿').click()
    const receipt = alice.waitForResponse('**/spark/send')
    release.resolve()
    await receipt
  } finally { release.resolve() }
  await expect(field(alice, '消息')).toHaveValue('请帮我确认会议日期。')
  await expect(chat(bob, '请帮我确认会议日期。')).toHaveCount(0)
  expect(calls).toHaveLength(3)
  await field(alice, '消息').press('Enter')
  await expect(field(alice, '消息')).toBeFocused()
  await expect(chat(alice, '周五下午见。')).toBeVisible()
  await expect(chat(bob, '周五下午见。')).toBeVisible()
  expect(calls).toHaveLength(4)
  expect(calls[2].tools?.map(t => t.function.name)).toContain('plugin_manager')
  expect(calls[2].tools?.map(t => t.function.name)).not.toContain('ask_friend_agent')
  expect(calls[3].messages).toContainEqual({ role: 'user', content: [{ type: 'text', text: '请帮我确认会议日期。' }] })
  expect(calls[3].messages.some(m => m.role === 'assistant' && JSON.stringify(m.content).includes('已读取便签。'))).toBe(true)
  expect(calls[3].messages.some(m => m.role === 'tool' && JSON.stringify(m.content).includes(note))).toBe(true)
  expect(JSON.stringify(calls[3].messages)).not.toContain('帮我拟一个短问题')
  expect(JSON.stringify(calls[3].messages)).not.toContain('SPARK_TEST_PERSONAL')
  // In a continued native session the original system message remains in history.
  // The live preference is a replacement reminder immediately before this input.
  const reminder = JSON.stringify(calls[3].messages.at(-2)?.content)
  expect(reminder).toContain('replaces the earlier instructions from spark-harness:persona')
  expect(reminder).toContain(updatedStyle)
  expect(reminder).not.toContain(privateStyle)
  const editor = await field(bob, '消息').boundingBox()
  const submit = await button(bob, '发送消息').boundingBox()
  expect(editor!.x).toBeGreaterThanOrEqual(12)
  expect(submit!.x + submit!.width).toBeLessThanOrEqual(bob.viewportSize()!.width - 12)
  await capture(alice, 'friends')
  await capture(bob, 'mobile')
  await grant(alice)
  await send(bob, '反向交办任务。')
  await expect(chat(bob, '已收到好友任务。')).toBeVisible()
  expect(calls).toHaveLength(5)
  await expect(alice.getByRole('log').getByRole('article', { name: '@bob', exact: true })).toContainText('反向交办任务。')
  await expect(alice.getByRole('log').getByRole('article', { name: '我的 Agent' })).toContainText('已收到好友任务。')
  expect(calls[4].messages.filter(m => m.role === 'system').map(m => m.content).join('\n')).toContain('当前发言人：好友 @bob')
  expect(JSON.stringify(calls[4].messages)).toContain('SPARK_TEST_PERSONAL')
  expect(JSON.stringify(calls[4].messages)).not.toContain(updatedStyle)
  expect(JSON.stringify(calls[4].messages)).not.toContain(note)
  for (const call of calls) {
    expect(call.messages.filter(m => m.role === 'system').map(m => m.content).join('\n')).toContain(bundledPrompt)
  }
  expect(calls[4].tools?.map(t => t.function.name)).toContain('read')
  await expect(button(alice, '让助手答复')).toHaveCount(0)
  await expect(button(bob, '让助手答复')).toHaveCount(0)
  await button(alice, '聊天设置').click()
  await button(alice, '删除好友').click()
  await expect(alice.getByRole('dialog', { name: '删除好友？' })).toContainText('@bob')
  await button(alice, '确认删除').click()
  await expect(chat(bob, '周五下午见。')).toHaveCount(0)
  await openUsage(bob, 'peer', 3)
  await capture(bob, 'usage-mobile')
  expect(errors).toEqual([])
})

test('friend access changes in another tab cannot revive a task, rebind a draft or silently replace it', async ({ pair, browser }) => {
  const { alice, calls, errors } = pair
  const bob = await pair.openBob()
  await Promise.all([register(alice, 'alice', '小栀'), register(bob, 'bob', '林屿')])
  await connect(alice, bob, 'bob')
  await agentEntry(alice, 'bob').click()
  await agentEntry(bob, 'alice').click()
  const editor = field(alice, '消息')
  const sendTask = button(alice, '发送消息')
  const sent: StudioApi['send'][0][] = []
  alice.on('request', r => {
    if (new URL(r.url()).pathname === '/spark/send') sent.push(r.postDataJSON())
  })
  await expect(editor).toBeDisabled()
  await button(bob, '聊天设置').click()
  const settings = bob.getByRole('dialog', { name: '聊天设置' })
  await expect(access(bob)).not.toBeChecked()
  await expect(settings.getByRole('switch')).toHaveCount(1)
  await expect(access(bob)).toHaveAccessibleDescription(/信任.*@alice.*本机工作区.*费用.*读取.*无法撤销/)
  await capture(bob, 'friend-access-mobile')
  await access(bob).press('Space')
  await expect(settings).toContainText('已在本机开启')
  await expect(editor).toBeEnabled()
  await settings.getByRole('button', { name: '关闭' }).click()
  await expect(field(bob, '消息')).toBeDisabled()
  const draft = '保留这条草稿'
  const release = pair.holdReply()
  try {
    await send(alice, '关闭后不应恢复的任务')
    await expect.poll(() => calls.length).toBe(1)
    await expect(bob.getByRole('log')).toContainText('正在执行')
    await expect(alice.getByRole('log')).toContainText('未收到回复')
    await expect(alice.getByRole('log')).not.toContainText('正在执行')
    await editor.fill(draft)
    await button(bob, '聊天设置').click()
    await access(bob).click()
    await expect(access(bob)).not.toBeChecked()
    await expect(editor).toBeDisabled()
    await expect(alice.getByRole('log')).not.toContainText('等待回复')
    await expect(editor).toHaveValue(draft)
    await expect(sendTask).toBeDisabled()
  } finally { release() }
  await access(bob).click()
  await expect(editor).toBeEnabled()
  await expect(sendTask).toBeDisabled()
  await expect(alice.locator('.spark-editor')).toContainText('请修改草稿')
  await editor.press('Enter')
  await expect(editor).toHaveValue(draft)
  expect(sent).toHaveLength(1)
  await button(alice, '新建会话').last().click()
  await personal(alice, '帮我拟个问题')
  await button(alice, '发给好友 Agent').click()
  await button(alice, '选择 @bob').click()
  await expect(button(alice, '替换草稿')).toBeEnabled()
  const other = await browser.newPage({ storageState: await bob.context().storageState() })
  try {
    await other.goto(new URL(bob.url()).origin)
    await navigate(other, '好友')
    await agentEntry(other, 'alice').click()
    await button(other, '聊天设置').click()
    await access(other).click()
    await expect(access(bob)).not.toBeChecked()
    await expect(button(alice, '替换草稿')).toBeDisabled()
    await access(other).click()
    await expect(access(bob)).toBeChecked()
    await expect(button(alice, '替换草稿')).toBeDisabled()
    await access(other).click()
    await expect(access(bob)).not.toBeChecked()
    await button(alice, '取消').click()
    await expect(button(alice, '选择 @bob')).toBeDisabled()
    await alice.keyboard.press('Escape')
  } finally { await other.close() }
  await navigate(alice, '好友')
  await expect(editor).toHaveValue(draft)
  await expect(editor).toBeDisabled()
  await expect(sendTask).toBeDisabled()
  expect(sent).toHaveLength(1)
  await access(bob).click()
  await expect(settings).toContainText('已在本机开启')
  await settings.getByRole('button', { name: '关闭' }).click()
  await expect(editor).toBeEnabled()
  await editor.press('Enter')
  await expect(editor).toHaveValue(draft)
  await expect(sendTask).toBeDisabled()
  await send(alice, '修改后直接交办')
  await expect(chat(alice, '已收到好友任务。')).toBeVisible()
  await expect(alice.getByRole('log').getByText('未收到回复')).toHaveCount(1)
  expect(sent.map(({ kind, taskRevision }) => [kind, taskRevision])).toEqual([['ask', 1], ['ask', 7]])
  expect(calls).toHaveLength(3)
  expect(JSON.stringify(calls[2].messages)).not.toContain('关闭后不应恢复的任务')
  expect(errors).toEqual([])
})

test('incoming tasks use the recipient’s live native model, preferences and standard tools', async ({ pair }) => {
  const { alice, calls, errors } = pair
  alice.setDefaultTimeout(15000)
  const bob = await pair.openBob()
  await navigate(alice, '设置')
  await button(alice, 'Agent 预设').click()
  await button(alice, '设为新任务默认: 聊天模式').click()
  await expect(button(alice, '新任务默认: 聊天模式')).toBeDisabled()
  await alice.getByText('模型', { exact: true }).first().click()
  await button(alice, '添加模型提供商').click()
  await alice.getByRole('tab', { name: '自定义模型 API' }).click()
  const form = alice.getByRole('tabpanel', { name: '自定义模型 API' })
  await form.getByLabel('Provider ID', { exact: true }).fill('current-provider')
  await form.getByLabel('显示名称', { exact: true }).fill('当前模型服务')
  await form.getByLabel('API 协议', { exact: true }).selectOption('openai-completions')
  await form.getByLabel('API 地址', { exact: true }).fill(pair.modelBaseUrl)
  await form.getByLabel('API 密钥', { exact: true }).fill('controlled-fixture-key')
  await form.getByRole('button', { name: '添加模型', exact: true }).click()
  await form.getByLabel('模型 ID 1', { exact: true }).fill('spark-current')
  await form.getByRole('button', { name: '创建提供商', exact: true }).click()
  await expect(alice.getByRole('button', { name: '编辑 当前模型服务 (current-provider)', exact: true })).toBeVisible()
  await alice.keyboard.press('Escape')
  await button(alice, '新建会话').last().click()
  await expect(button(alice, '聊天模式')).toBeVisible()
  await button(alice, '选择模型，当前 spark-demo').click()
  await alice.getByRole('menuitem', { name: '模型 spark-demo', exact: true }).click()
  await alice.getByRole('menuitemradio', { name: /spark-current/ }).click()
  await personal(alice, 'LOCAL_PRIVATE_HISTORY_DO_NOT_FORWARD')
  await expect(alice.getByText('请帮我确认会议日期。', { exact: true }).first()).toBeVisible()
  expect(calls[0].model).toBe('spark-current')
  await Promise.all([register(alice, 'alice', 'Alice'), register(bob, 'bob', 'Bob')])
  await connect(bob, alice, 'alice')
  await agentEntry(bob, 'alice').click()
  await agentEntry(alice, 'bob').click()
  await grant(alice)
  const mention = '@[示例](dsh-session:' + Buffer.from('"synthetic-session"').toString('base64url') + ')'
  await send(bob, '请使用你自己的当前配置答复。' + mention)
  await expect(chat(bob, '已收到好友任务。')).toBeVisible()
  expect(calls).toHaveLength(2)
  expect(calls[1].model).toBe('spark-current')
  expect(calls[0].tools?.map(t => t.function.name)).toContain('web_fetch')
  expect(calls[0].tools?.map(t => t.function.name)).not.toContain('ask_friend_agent')
  expect(calls[1].tools?.map(t => t.function.name)).toEqual(expect.arrayContaining(['read', 'write']))
  expect(calls[1].tools?.map(t => t.function.name)).not.toContain('ask_friend_agent')
  expect(calls[1].messages).toContainEqual({ role: 'user', content: [{ type: 'text', text: '请使用你自己的当前配置答复。' + mention }] })
  const system = (index: number) => calls[index].messages.filter(m => m.role === 'system').map(m => m.content).join('\n')
  expect(system(0)).toContain('SPARK_TEST_PERSONAL')
  expect(system(1)).toContain('SPARK_TEST_PERSONAL')
  expect(system(1)).toContain(bundledPrompt)
  expect(system(1)).toContain('当前发言人：好友 @bob')
  expect(JSON.stringify(calls[1].messages)).not.toContain('LOCAL_PRIVATE_HISTORY_DO_NOT_FORWARD')
  const counts = await alice.evaluate(async () => {
    async function count(channel: string) {
      const response = await fetch('/spark/usage', { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-spark-client': '1' }, body: JSON.stringify({ channel, days: 0 }) })
      return (await response.json()).totals.requests
    }
    return { personal: await count('personal'), peer: await count('peer') }
  })
  expect(counts).toEqual({ personal: 1, peer: 1 })
  await capture(alice, 'native-live-defaults')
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

test('Token usage: search, rank and open requests across pages without changing totals or CSV', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const now = Date.now()
  const models = Array.from({ length: 64 }, (_, i) => i % 2 ? 'deepseek-flash' : 'demo-' + i)
  models.push('Atlas+1', 'Atlas+10', 'deepseek-v4-pro')
  const samples = models.map((model, i) => ({
    model, time: i ? now - 86_400_000 - i * 60_000 : now,
    session: 'private-session-' + (i % 21), firstToken: null, speed: null,
    uncachedInputTokens: model === 'Atlas+1' ? 9000 : i + 1, cacheReadTokens: 2,
    cacheWriteTokens: 0, outputTokens: model === 'deepseek-v4-pro' ? 800 : 0,
  }))
  const report = usageReport(samples)
  const peer = usageReport([{ ...samples[0], session: 'private-peer', model: 'peer-only' }])
  const queries: StudioApi['usage'][0][] = []
  await alice.route('**/spark/usage', route => {
    const query = route.request().postDataJSON()
    queries.push(query)
    return route.fulfill({ json: query.channel === 'peer' ? peer : query.days === 1 ? usageReport([samples[0]]) : report })
  })
  await navigate(alice, 'Token 用量')
  const usage = alice.getByRole('region', { name: 'Token 用量' })
  const details = usage.locator('.spark-usage-breakdown')
  const rows = details.getByRole('listitem')
  const first = rows.first().locator('.spark-usage-label b')
  const sort = details.getByRole('combobox', { name: '明细排序' })
  const search = details.getByRole('textbox', { name: '搜索模型或会话' })
  const summary = usage.locator('.spark-usage-summary')
  await expect(first).toHaveText('Atlas+1')
  await expect(summary).toContainText('次请求未定价，不计入费用')
  const totals = await summary.innerText()
  const reads = queries.length
  await sort.selectOption('requests')
  await expect(first).toHaveText('deepseek-flash')
  await sort.selectOption('cost')
  await expect(first).toHaveText('deepseek-v4-pro')
  await expect(rows.nth(2)).toContainText('未定价')

  await details.getByRole('textbox', { name: '搜索模型' }).fill(' ATLAS+1 ')
  await expect(rows).toHaveCount(2)
  await details.getByRole('button', { name: '查看 Atlas+1 的请求明细' }).press('Enter')
  await expect(search).toBeFocused()
  await expect(rows).toHaveCount(1)
  await expect(first).toHaveText('Atlas+1')
  await search.press('Escape')
  await expect(first).toHaveText('demo-0')
  await details.getByRole('button', { name: '下一页' }).click()
  await expect(details.getByText('2 / 6')).toBeVisible()
  await expect(first).toBeInViewport()
  await sort.selectOption('cost')
  await expect(first).toHaveText('deepseek-v4-pro')
  await sort.selectOption('tokens')
  await expect(first).toHaveText('Atlas+1')
  await search.fill('aTlAs+1')
  await expect(rows).toHaveCount(2)
  await expect(details.getByRole('status')).toContainText('不影响总览和 CSV 导出')
  expect(await summary.innerText()).toBe(totals)
  const download = alice.waitForEvent('download')
  await usage.getByRole('button', { name: '导出 CSV' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  expect(csv.trim().split(/\r?\n/).slice(1).map(line => line.split(',')[2]))
    .toEqual(report.recent.map(row => '"' + row.model + '"'))
  expect(csv).not.toContain('private-session-')

  const session = report.recent[64].session
  const fragment = session.slice(-8).toUpperCase()
  await search.fill(fragment)
  await expect(rows).toHaveCount(4)
  await details.getByRole('tab', { name: '按会话' }).click()
  const sessions = details.getByRole('textbox', { name: '搜索会话' })
  await expect(sessions).toHaveValue('')
  await sessions.fill(fragment)
  await expect(first).toHaveText(session)
  await expect(rows.locator('[data-label="预估费用"]')).toContainText('*')
  await details.getByRole('button', { name: '查看 ' + session + ' 的请求明细' }).click()
  await expect(rows).toHaveCount(4)
  await search.fill('[')
  await expect(details.getByRole('status')).toContainText('没有匹配的结果')
  await expect(rows).toHaveCount(0)
  await details.getByRole('button', { name: '清空搜索' }).click()
  await expect(search).toBeFocused()
  await expect(first).toHaveText('demo-0')
  expect(queries).toHaveLength(reads)

  await search.fill('Atlas')
  await usage.getByRole('button', { name: '今天', exact: true }).click()
  await expect(first).toHaveText('demo-0')
  await expect(search).toHaveValue('')
  await search.fill('demo')
  await usage.getByRole('tab', { name: '好友任务' }).click()
  await expect(first).toHaveText('peer-only')
  await expect(search).toHaveValue('')
  await expect(usage).not.toContainText('private-peer')
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('Token usage return: restore the selected model or session after paging through its requests', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const now = Date.now()
  const samples = Array.from({ length: 22 * 13 }, (_, i) => ({
    model: 'demo-' + (i % 22), session: 'private-' + (i % 22), time: now - i,
    firstToken: null, speed: null, uncachedInputTokens: (i % 22) + 1,
    cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0,
  }))
  let report = usageReport(samples)
  let reads = 0
  await alice.route('**/spark/usage', route => {
    reads++
    return route.fulfill({ json: report })
  })
  await navigate(alice, 'Token 用量')
  const usage = alice.getByRole('region', { name: 'Token 用量' })
  const details = usage.locator('.spark-usage-breakdown')
  const search = details.getByRole('textbox')
  const sort = details.getByRole('combobox', { name: '明细排序' })
  const next = details.getByRole('button', { name: '下一页' })
  const back = details.getByRole('button', { name: /^返回(模型|会话)列表$/ })
  const rows = details.getByRole('listitem')
  await expect(rows).toHaveCount(12)
  const initialReads = reads
  for (const [group, term, order] of [['模型', ' DEMO- ', 'requests'], ['会话', '会话', 'cost']]) {
    const tab = details.getByRole('tab', { name: '按' + group })
    await tab.click()
    await search.fill(term)
    await sort.selectOption(order)
    await next.click()
    const label = await rows.last().locator('.spark-usage-label b').innerText()
    const open = button(alice, '查看 ' + label + ' 的请求明细')
    await open.press('Enter')
    await expect(back).toHaveAccessibleName('返回' + group + '列表')
    await sort.selectOption('tokens')
    await next.click()
    await expect(rows).toHaveCount(1)
    await back.press('Enter')
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(search).toHaveValue(term)
    await expect(sort).toHaveValue(order)
    await expect(details.getByRole('list')).toHaveAccessibleName('第 2 页，共 2 页')
    await expect(open).toBeFocused()
    await expect(open).toBeInViewport({ ratio: 1 })
    await expect(back).toHaveCount(0)
  }

  const drill = rows.last().getByRole('button')
  await drill.click()
  await search.press('Escape')
  await expect(back).toHaveCount(0)
  const models = details.getByRole('tab', { name: '按模型' })
  await models.click()
  await drill.click()
  await search.fill('demo')
  await expect(back).toHaveCount(0)
  await models.click()
  await drill.click()
  await models.click()
  await expect(search).toHaveValue('')
  await expect(back).toHaveCount(0)
  await next.click()
  await drill.click()
  expect(reads).toBe(initialReads)
  report = usageReport(samples.slice(1, 3))
  await usage.getByRole('button', { name: '刷新' }).click()
  await expect(details.getByRole('status')).toContainText('没有匹配的结果')
  await back.click()
  await expect(details.getByRole('list')).toHaveAccessibleName('第 1 页，共 1 页')
  await expect(search).toBeFocused()
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('original workspace: native question, settings, session tools and built-in Token usage', async ({ pair }) => {
  const { alice, calls, errors, titleCalls } = pair
  await expect(button(alice, '插件')).toBeVisible()
  await expect(alice.locator('img[src="/spark.svg"]')).toBeVisible()
  await expect(alice.locator('img[src="/spark.png"]')).toBeVisible()
  await navigate(alice, '设置')
  await alice.getByText('模型', { exact: true }).first().click()
  await expect(alice.getByText('添加模型提供商', { exact: true })).toBeVisible()
  await expect(alice.locator('body')).not.toContainText(/DeepSeek Harness|DeepSeek API|插件市场|上传 Session Log/)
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
  const actions = alice.locator('[data-turn-tail]')
  await expect(actions.getByRole('button', { name: '复制', exact: true })).toBeVisible()
  await expect(actions.getByRole('button', { name: '发给好友 Agent' })).toBeVisible()
  await expect(alice.getByRole('button', { name: /好的回答|有问题的回答/, includeHidden: true })).toHaveCount(0)
  await expect(alice.locator('body')).not.toContainText(/deepseek-harness|DeepSeek Harness/i)
  expect(calls[0].model).toBe('spark-demo')
  expect(calls).toHaveLength(2)
  expect(JSON.stringify(calls[0].messages)).toContain('SPARK_TEST_PERSONAL')
  const tools = calls[0].tools?.map(t => t.function.name)
  expect(tools).toContain('ask_user_question')
  expect(tools).toContain('plugin_manager')
  expect(tools).not.toContain('plugin_market')
  await capture(alice, 'conversation')
  await alice.locator('[data-composer-input="true"]').click()
  await alice.keyboard.type('/')
  const commands = alice.getByRole('listbox')
  await expect(commands.getByRole('option').filter({ hasText: '下载日志' })).toBeVisible()
  await expect(commands).not.toContainText(/反馈|feedback/i)
  await alice.keyboard.press('Escape')
  await alice.keyboard.press('Backspace')
  const usage = await openUsage(alice, 'personal')
  await capture(alice, 'usage')
  for (const name of ['按会话', '按时间', '请求明细']) {
    const tab = usage.getByRole('tab', { name })
    await tab.click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
  }
  await expect(usage).toContainText('spark-demo')
  const pending = alice.waitForEvent('download')
  await usage.getByRole('button', { name: '导出 CSV' }).click()
  const file = await pending
  expect(file.suggestedFilename()).toBe('spark-usage-personal-7d.csv')
  const csv = await readFile(await file.path(), 'utf8')
  expect(csv.trim().split(/\r?\n/)).toHaveLength(3)
  expect(csv).toContain('spark-demo')
  expect(csv).not.toMatch(privateContent)
  await usage.getByRole('button', { name: '全部', exact: true }).click()
  await expect(usage.getByText('60', { exact: true }).first()).toBeVisible()
  await usage.getByRole('tab', { name: '好友任务' }).click()
  await expect(usage.getByRole('status')).toHaveText('此期间暂无好友任务用量')
  await expect(usage.getByText('Token 合计')).toHaveCount(0)
  await expect(usage.getByRole('button', { name: '导出 CSV' })).toBeDisabled()
  const legacy = await alice.evaluate(async () => {
    const r = await fetch('/dsh-token-dashboard/stats')
    return r.ok && r.headers.get('content-type')?.startsWith('application/json')
  })
  expect(legacy).toBeFalsy()
  const restored = await pair.readAfterRestart()
  expect(restored.partial).toBe(0)
  expect(restored.totals).toMatchObject({ requests: 2, uncachedInputTokens: 40, outputTokens: 14, cacheReadTokens: 6 })
  expect(JSON.stringify(restored)).not.toMatch(privateContent)
  expect(errors).toEqual([])
})
