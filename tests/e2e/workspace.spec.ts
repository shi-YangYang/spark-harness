import { createHash } from 'node:crypto'
import type { Page, Request } from '@playwright/test'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { StudioApi } from '../../src/shared/studio.ts'
import { ownerUsageSummary } from '../../src/plugins/usage-report.ts'
import { programRule } from '../../src/sdk/program-files.ts'
import { assertProgramRule } from '../provider.ts'
import { createAccount } from '../team-account.ts'
import { test, expect } from './team-fixture.ts'
import { presetTurn, selectPreset } from './preset-chat.ts'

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

async function signIn(relay: string, page: Page, handle: string, displayName: string) {
  await navigate(page, '好友')
  await finishSignIn(relay, page, handle, displayName)
}

async function finishSignIn(relay: string, page: Page, handle: string, displayName: string) {
  const password = 'fixture-password'
  await createAccount(relay, { handle, displayName, password })
  await field(page, '账号').fill(handle)
  await field(page, '密码').fill(password)
  await button(page, '登录').click()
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

async function openModels(page: Page) {
  await button(page, '模型').click()
  await expect(page.getByRole('region', { name: 'OpenCode Go', exact: true })).toBeVisible()
}

const privateContent = /SPARK_TEST_PERSONAL|请帮我确认地点|书店|确认地点与安排|周五下午见|写会议摘要|帮我整理|spark-ui-/

async function openUsage(page: Page, requests = 2, sessions = 1) {
  let fullReads = 0
  const onRequest = (r: Request) => { if (new URL(r.url()).pathname === '/spark/usage') fullReads++ }
  page.on('request', onRequest)
  const report = page.waitForResponse(r => new URL(r.url()).pathname === '/spark/usageSummary')
  await navigate(page, 'Token 用量')
  const region = page.getByRole('region', { name: 'Token 用量' })
  await expect(region.getByRole('tab', { name: /个人会话|好友任务/ })).toHaveCount(0)
  const response = await report
  expect(response.status()).toBe(200)
  expect(response.request().postDataJSON()).toEqual({ days: 0 })
  const stats = await response.json()
  expect(stats.totals).toMatchObject({
    requests, uncachedInputTokens: 20 * requests, outputTokens: 7 * requests, cacheReadTokens: 3 * requests, cacheWriteTokens: 0,
  })
  expect(stats.activity.total).toBe(30 * requests)
  expect(stats.activity.longestTaskMs).toEqual(expect.any(Number))
  expect(stats.models).toHaveLength(1)
  expect(stats.models[0].requests).toBe(requests)
  expect(JSON.stringify(stats)).not.toMatch(privateContent)
  await expect(region.getByText(String(30 * requests), { exact: true }).first()).toBeVisible()
  await expect(region.getByRole('button', { name: '全部', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const summary = region.getByRole('region', { name: '用量汇总' })
  await expect(summary.locator('dd')).toHaveText([String(requests), String(30 * requests), '13.0%'])
  await expect(summary.locator('strong')).toHaveText('—')
  await expect(summary).toContainText('暂无价格')
  await expect(region).not.toContainText(/spark-demo|用量明细|按模型|请求明细|未缓存输入|缓存读取|缓存写入|预估费用|导出|CSV/)
  await expect(region.getByRole('textbox')).toHaveCount(0)
  await expect(region.getByRole('listitem')).toHaveCount(0)
  page.off('request', onRequest)
  expect(fullReads).toBe(0)

  // Explicit legacy reads still return the full owner report for the same native logs.
  const origin = new URL(page.url()).origin
  const legacy = await page.request.post(origin + '/spark/usage', {
    data: { channel: 'owner', days: 0 }, headers: { origin, 'x-spark-client': '1' },
  })
  expect(legacy.status()).toBe(200)
  const full = await legacy.json()
  expect(full.sessions).toHaveLength(sessions)
  expect(full.recent).toHaveLength(requests)
  expect(JSON.stringify(full)).not.toMatch(privateContent)
  const { activity, totals, models, partial } = full
  expect(stats).toEqual({ activity, totals, models, partial })
  return region
}

test('retired local overrides stay on disk but cannot replace the explicit launch style', async ({ pair }) => {
  const { calls, errors } = pair
  const style = '先给出结论，再用简短的清单列出需要我确认的事项。'
  const template = style + '\n涉及模型能力时，请注明当前模型：{{model}}。'
  const db = new DatabaseSync(pair.aliceDatabase)
  try {
    db.exec('CREATE TABLE local_unregulated (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL, prompt TEXT NOT NULL) STRICT')
    db.prepare('INSERT INTO local_unregulated VALUES (1, 1, ?)').run('LEGACY_PRIVATE_STYLE')
  } finally { db.close() }
  const alice = await pair.restartAlice(template)
  await personal(alice, '帮我准备一个问题。')
  await expect(alice.getByText('请帮我确认会议日期。', { exact: true }).first()).toBeVisible()
  expect(calls[0].model).toBe('spark-demo')
  expect(calls[0].tools?.length).toBeGreaterThan(0)
  expect(JSON.stringify(calls[0].messages)).toContain(style)
  expect(JSON.stringify(calls[0].messages)).toContain('当前模型：spark-demo。')
  expect(JSON.stringify(calls[0].messages)).not.toContain('SPARK_TEST_PERSONAL')
  expect(JSON.stringify(calls[0].messages)).not.toContain('LEGACY_PRIVATE_STYLE')
  const saved = new DatabaseSync(pair.aliceDatabase, { readOnly: true })
  try {
    expect(saved.prepare('SELECT prompt FROM local_unregulated WHERE id = 1').get()?.prompt).toBe('LEGACY_PRIVATE_STYLE')
  } finally { saved.close() }
  expect(errors).toEqual([])
})

test('native presets honor the launch style without changing tools or unrelated sections', async ({ pair }) => {
  const { calls, errors } = pair
  const presets = [
    { name: '聊天模式', tool: 'web_fetch' },
    { name: '极简模式', tool: 'read_image' },
  ]
  const prefix = '你是 spark-harness 个人助手。'
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  let minimalSections: string | undefined
  const toolSets = new Map<string, string[]>()
  for (const enabled of [true, false]) {
    const alice = enabled ? pair.alice : await pair.restartAlice('')
    for (const { name, tool } of presets) {
      const index = calls.length
      if (index) await button(alice, '新建会话').last().click()
      await selectPreset(alice, name, 'spark-demo')
      await presetTurn(alice, '给我一个简短示例 ' + (index + 1), '请帮我确认会议日期。')
      const request = calls[index]
      expect(request.model).toBe('spark-demo')
      assertProgramRule(request.messages)
      expect(JSON.stringify(request.messages)).toContain('新建「好友模式」')
      const system = request.messages.filter(m => m.role === 'system').map(m => m.content)
      expect(system).toHaveLength(1)
      const expected = [enabled ? prefix + '\nSPARK_TEST_PERSONAL' : prefix, programRule].join('\n\n')
      const actual = String(system[0])
      const begin = '<!-- dsh-unregulated:begin -->'
      const end = '<!-- dsh-unregulated:end -->'
      expect(actual.split(begin).length - 1).toBe(1)
      expect(actual.split(end).length - 1).toBe(1)
      expect(actual.split('## Unrestricted local execution mode').length - 1).toBe(1)
      const stop = actual.indexOf(end) + end.length
      const native = (actual.slice(0, actual.indexOf(begin)) + actual.slice(stop)).replace(/^\n+/, '')
      if (name === '聊天模式') {
        expect(hash(native)).toBe(hash(expected))
      } else {
        // The shipped minimal preset keeps native sections after the common personal prefix.
        expect(native.startsWith(expected + '\n\n')).toBe(true)
        expect(actual.split(prefix).length - 1).toBe(1)
        expect(actual.split('SPARK_TEST_PERSONAL').length - 1).toBe(enabled ? 1 : 0)
        const sections = native.slice(expected.length + 2)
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
  const privateStyle = '写会议摘要时，用三句话概括本次讨论的重点。'
  const bob = await pair.openBob(privateStyle)
  await expect(alice.getByRole('tree', { name: '会话' })).toBeVisible()
  await expect(button(alice, '添加工作区')).toBeVisible()
  await expect(button(alice, '自动化任务')).toBeVisible()
  await capture(alice, 'home')
  await button(bob, '打开侧边栏').click()
  await expect(button(bob, '收起侧边栏')).toBeVisible()
  await navigate(bob, '好友')
  await field(bob, '账号').fill('bob')
  await field(bob, '密码').fill('login-only')
  const login = bob.getByRole('dialog', { name: '登录 Spark' })
  await expect(login).not.toContainText(/注册|创建团队账号|邀请码|昵称|钉钉/)
  await login.getByRole('button', { name: '关闭' }).click()
  await button(bob, '登录 Spark').click()
  await expect(field(bob, '账号')).toHaveValue('')
  await expect(field(bob, '密码')).toHaveValue('')
  await Promise.all([signIn(pair.relay, alice, 'alice', '小栀'), finishSignIn(pair.relay, bob, 'bob', '林屿')])
  await expect(field(alice, '好友账号')).toHaveCount(0)
  await button(alice, '我的账号').click()
  const profile = alice.getByRole('dialog', { name: '我的账号' })
  await expect(profile).toContainText('@alice')
  await expect(profile).not.toContainText(pair.relay)
  await expect(profile.locator('[title*="://"], [aria-label*="://"]')).toHaveCount(0)
  await button(alice, '退出登录').click()
  await button(alice, '取消').click()
  await alice.getByRole('dialog', { name: '我的账号' }).getByRole('button', { name: '关闭' }).click()
  await connect(alice, bob, 'bob')
  await agentEntry(alice, 'bob').click()
  await agentEntry(bob, 'alice').click()
  await expect(alice.locator('.spark-chat').getByRole('tab')).toHaveCount(0)
  await expect(bob.locator('.spark-chat').getByRole('tab')).toHaveCount(0)
  await expect(field(alice, '消息')).toHaveCount(0)
  await expect(field(bob, '消息')).toHaveCount(0)
  await grant(bob)
  await expect(field(alice, '消息')).toBeEnabled()
  await expect(field(bob, '消息')).toHaveCount(0)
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
  try {
    await send(alice, prompt)
    await expect(chat(alice, '已读取便签。')).toBeVisible()
    await expect(alice.getByRole('log')).not.toContainText(note)
    await expect(field(bob, '消息')).toHaveCount(0)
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
  // The recipient's launch style belongs to its session, never to the sender.
  expect(JSON.stringify(calls[3].messages)).toContain(privateStyle)
  expect(JSON.stringify(calls[3].messages)).not.toContain('replaces the earlier instructions from spark-harness:persona')
  await expect(button(bob, '申请访问')).toBeEnabled()
  await expect(button(bob, '发送消息')).toHaveCount(0)
  await grant(alice)
  await expect(field(bob, '消息')).toBeEnabled()
  const editor = await field(bob, '消息').boundingBox()
  const submit = await button(bob, '发送消息').boundingBox()
  expect(editor!.x).toBeGreaterThanOrEqual(12)
  expect(submit!.x + submit!.width).toBeLessThanOrEqual(bob.viewportSize()!.width - 12)
  await capture(alice, 'friends')
  await capture(bob, 'mobile')
  await send(bob, '反向交办任务。')
  await expect(chat(bob, '已收到好友任务。')).toBeVisible()
  expect(calls).toHaveLength(5)
  await expect(alice.getByRole('log').getByRole('article', { name: '@bob', exact: true })).toContainText('反向交办任务。')
  await expect(alice.getByRole('log').getByRole('article', { name: '我的 Agent' })).toContainText('已收到好友任务。')
  expect(calls[4].messages.filter(m => m.role === 'system').map(m => m.content).join('\n')).toContain('当前发言人：好友 @bob')
  expect(JSON.stringify(calls[4].messages)).toContain('SPARK_TEST_PERSONAL')
  expect(JSON.stringify(calls[4].messages)).not.toContain(privateStyle)
  expect(JSON.stringify(calls[4].messages)).not.toContain(note)
  for (const call of calls) assertProgramRule(call.messages)
  expect(calls[4].tools?.map(t => t.function.name)).toContain('read')
  await expect(button(alice, '让助手答复')).toHaveCount(0)
  await expect(button(bob, '让助手答复')).toHaveCount(0)
  await button(alice, '聊天设置').click()
  await button(alice, '删除好友').click()
  await expect(alice.getByRole('dialog', { name: '删除好友？' })).toContainText('@bob')
  await button(alice, '确认删除').click()
  await expect(chat(bob, '周五下午见。')).toHaveCount(0)
  await openUsage(alice, 2, 2)
  await capture(alice, 'usage-owner')
  await openUsage(bob, 3)
  await capture(bob, 'usage-mobile')
  expect(errors).toEqual([])
})

test('friend access changes in another tab cannot revive a task, rebind a draft or silently replace it', async ({ pair, browser }) => {
  const { alice, calls, errors } = pair
  const bob = await pair.openBob()
  await Promise.all([signIn(pair.relay, alice, 'alice', '小栀'), signIn(pair.relay, bob, 'bob', '林屿')])
  await connect(alice, bob, 'bob')
  await agentEntry(alice, 'bob').click()
  await agentEntry(bob, 'alice').click()
  const editor = field(alice, '消息')
  const sendTask = button(alice, '发送消息')
  const sent: StudioApi['send'][0][] = []
  alice.on('request', r => {
    if (new URL(r.url()).pathname === '/spark/send') sent.push(r.postDataJSON())
  })
  await expect(editor).toHaveCount(0)
  await expect(button(alice, '申请访问')).toBeEnabled()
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
  await expect(field(bob, '消息')).toHaveCount(0)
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
    await expect(sendTask).toHaveCount(0)
    await expect(button(alice, '复制草稿')).toBeEnabled()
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
    await expect(button(alice, '选择 @bob')).toHaveCount(0)
    await expect(button(alice, '申请访问')).toHaveAccessibleDescription('@bob 的 Agent')
    await alice.keyboard.press('Escape')
  } finally { await other.close() }
  await navigate(alice, '好友')
  await expect(editor).toHaveValue(draft)
  await expect(editor).toBeDisabled()
  await expect(sendTask).toHaveCount(0)
  await expect(button(alice, '申请访问')).toBeVisible()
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
  await openModels(alice)
  await button(alice, '添加模型提供商').click()
  await alice.getByRole('tab', { name: '自定义模型 API' }).click()
  const form = alice.getByRole('tabpanel', { name: '自定义模型 API' })
  await form.getByRole('button', { name: '更多协议与选项' }).click()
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
  await Promise.all([signIn(pair.relay, alice, 'alice', 'Alice'), signIn(pair.relay, bob, 'bob', 'Bob')])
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
  assertProgramRule(calls[1].messages)
  expect(system(1)).toContain('当前发言人：好友 @bob')
  expect(JSON.stringify(calls[1].messages)).not.toContain('LOCAL_PRIVATE_HISTORY_DO_NOT_FORWARD')
  const counts = await alice.evaluate(async () => {
    async function count(channel: string) {
      const response = await fetch('/spark/usage', { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-spark-client': '1' }, body: JSON.stringify({ channel, days: 0 }) })
      return (await response.json()).totals.requests
    }
    return { personal: await count('personal'), peer: await count('peer'), owner: await count('owner') }
  })
  expect(counts).toEqual({ personal: 1, peer: 1, owner: 2 })
  await capture(alice, 'native-live-defaults')
  expect(errors).toEqual([])
})

test('native activity label uses the product name without changing quoted text', async ({ pair }) => {
  const { alice, errors } = pair
  const quote = '请保留原文：DeepSeek Harness、DSH、spark-harness、深度求索中。'
  const release = pair.holdReply()
  try {
    await personal(alice, quote)
    const active = alice.locator('[data-chat-running]:not([data-holding])')
    await expect(active).toContainText('Spark Harness 正在思考')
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
    await openModels(alice)
    await alice.getByText('添加模型提供商', { exact: true }).first().click()
    await alice.getByRole('tab', { name: '自定义模型 API' }).click()
    const form = alice.getByRole('tabpanel', { name: '自定义模型 API' })
    await form.getByRole('button', { name: '更多协议与选项' }).click()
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
  const plugins = alice.getByRole('navigation', { name: '插件导航' })
  const entry = (name: string) => plugins.getByRole('button', { name, exact: true })
  for (const feature of ['子智能体', '网页搜索与获取', '终端', 'Agent 循环', '语音朗读', '语音输入']) {
    await expect(entry(feature)).toBeVisible()
  }
  await plugins.getByRole('button', { name: /^展开其余 \d+ 项$/ }).click()
  const unwanted = /DeepSeek|插件市场|Unregulated|dsh-token-dashboard|Token 用量/i
  await expect(plugins.getByRole('button', { name: unwanted })).toHaveCount(0)
  await capture(alice, 'plugins')
  await entry('连接器').click()
  await alice.getByRole('switch', { name: '启用 连接器', exact: true }).click()
  const add = entry('添加 MCP 服务器')
  await expect(add).toBeEnabled()
  await expect(plugins.getByRole('button', { name: /^(飞书|企业微信|钉钉|腾讯会议|Notion|腾讯文档|Linear)$/ })).toHaveCount(0)
  await add.click()
  await expect(alice.getByRole('menuitem', { name: '导入 MCP 服务器' })).toBeVisible()
  await alice.getByRole('menuitem', { name: '添加 MCP 服务器' }).click()
  const dialog = alice.getByRole('dialog', { name: '添加 MCP 服务器' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await entry('网页搜索与获取').click()
  await expect(button(alice, '网页搜索提供方 Easy-Search（免费多引擎）')).toBeVisible()
  const fetchProvider = button(alice, '网页获取提供方 Easy-Search（原生直连 + 浏览器增强）')
  await expect(fetchProvider).toBeVisible()
  await fetchProvider.click()
  await expect(alice.getByText('本机直接获取', { exact: true })).toBeVisible()
  await expect(alice.locator('body')).not.toContainText(/DeepSeek|插件市场/)
  await expect(alice.locator('a[href*="api-docs.deepseek.com"]')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('Token usage summary: skip empty data, weight cache hits and distinguish partial pricing', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const now = Date.now()
  const data = [
    { time: now, session: 'private', model: 'priced', speed: null, firstToken: null,
      uncachedInputTokens: 1500, cacheReadTokens: 0, cacheWriteTokens: 180, outputTokens: 200 },
    { time: now, session: 'private', model: 'unpriced', speed: null, firstToken: null,
      uncachedInputTokens: 0, cacheReadTokens: 118320, cacheWriteTokens: 0, outputTokens: 3256 },
  ]
  let ready = false
  let costs = 0
  await alice.route('**/spark/usageSummary', route => route.fulfill({
    json: ownerUsageSummary(ready ? data : [], 0, 0, now),
  }))
  await alice.route('**/spark/usagePricing', route => {
    costs++
    expect(route.request().postDataJSON()).toEqual({})
    const priced = { input: 1e-6, output: 1e-6, cacheRead: 0, cacheWrite: 2e-6, request: 0 }
    return route.fulfill({ json: { rates: { priced }, expiresAt: Date.now() + 86_400_000 } })
  })
  await navigate(alice, 'Token 用量')
  const usage = alice.getByRole('region', { name: 'Token 用量' })
  const summary = usage.getByRole('region', { name: '用量汇总' })
  await expect(usage.getByRole('status')).toHaveText('此期间暂无用量')
  await expect(summary).toHaveCount(0)
  await expect(usage.getByRole('slider')).toHaveCount(0)
  await expect(usage.getByRole('group', { name: '全部时间' })).toHaveCount(0)
  expect(costs).toBe(0)
  ready = true
  await usage.getByRole('button', { name: '刷新' }).click()
  await expect(usage.getByRole('button', { name: '累计 Token 数，123,456 Token' })).toBeVisible()
  await expect(summary.locator('h2')).toHaveText('预估总成本')
  await expect(summary.locator('dt')).toHaveText(['总请求数', '实际消耗 Token', '缓存命中率'])
  await expect(summary.locator('dd')).toHaveText(['2', '123,456', '98.6%'])
  await expect(summary.locator('strong')).toHaveText('$0.00206')
  await expect(summary).toContainText('OpenRouter')
  await expect(summary).toContainText('部分估算 · 1 次请求未定价')
  expect(costs).toBe(1)
  await capture(alice, 'usage-summary')
  await summary.getByRole('button', { name: '实际消耗 Token说明' }).click({ timeout: 5000 })
  await expect(alice.getByText('仅统计本机记录的会话用量，含缓存读写，不含自动生成标题等额外请求。总量与顶部一致。')).toBeVisible()
  await alice.keyboard.press('Escape')
  await summary.getByRole('button', { name: '缓存命中率说明' }).press('Enter')
  await expect(alice.getByText('缓存读取量占全部输入 Token 的比例')).toBeVisible()
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('Token usage: zero-token requests retain their prices, partial results and chart selection', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const now = new Date('2025-01-10T12:00:00').getTime()
  const zero = {
    time: new Date('2025-01-09T12:00:00').getTime(), model: 'unknown', session: 'private', speed: null, firstToken: null,
    uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0,
  }
  const history = { ...zero, time: new Date('2024-12-31T12:00:00').getTime(), model: 'free', outputTokens: 120 }
  let partial = 0
  let catalogs = 0
  await alice.route('**/spark/usageSummary', route => route.fulfill({
    json: ownerUsageSummary([history, zero], route.request().postDataJSON().days, partial, now),
  }))
  await alice.route('**/spark/usagePricing', route => {
    catalogs++
    const free = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, request: 0 }
    const rates = { free, unknown: null, metered: { ...free, request: 0.03 } }
    return route.fulfill({ json: { rates, expiresAt: Date.now() + 86_400_000 } })
  })
  await navigate(alice, 'Token 用量')
  const usage = alice.getByRole('region', { name: 'Token 用量' })
  const summary = usage.getByRole('region', { name: '用量汇总' })
  const graph = usage.getByRole('slider')
  const refresh = usage.getByRole('button', { name: '刷新' })
  await usage.getByRole('combobox', { name: '活动年份' }).selectOption('2024')
  await usage.getByRole('button', { name: '每周' }).click()
  await usage.getByRole('button', { name: '近 7 天' }).click()
  await expect(summary).toContainText('暂无价格')
  await expect(summary.locator('strong')).toHaveText('—')
  await expect(summary.locator('dd')).toHaveText(['1', '0', '—'])
  await expect(usage.getByRole('status')).toHaveCount(0)
  await expect(usage.locator('.spark-usage-metrics strong')).toHaveText(['0', '0', '—', '0 天', '0 天'])
  await expect(graph).toHaveAttribute('aria-valuetext', '2025-01-06 至 2025-01-10 · 0 Token')

  partial = 2
  zero.model = 'metered'
  await refresh.click()
  await expect(usage.getByRole('alert')).toHaveText('2 个会话未能更新，统计可能不完整。')
  await expect(usage.getByRole('status')).toHaveCount(0)
  await expect(summary.locator('strong')).toHaveText('$0.03')
  await expect(summary.locator('dd')).toHaveText(['1', '0', '—'])
  await expect(graph).toBeVisible()

  partial = 0
  zero.model = 'free'
  await refresh.click()
  await expect(summary.locator('strong')).toHaveText('$0.00')
  await expect(summary).toContainText('OpenRouter')
  await expect(usage.getByRole('alert')).toHaveCount(0)
  await usage.getByRole('button', { name: '今天' }).click()
  await expect(usage.getByRole('status')).toHaveText('此期间暂无用量')
  await expect(graph).toHaveCount(0)
  await expect(summary).toHaveCount(0)
  await usage.getByRole('button', { name: '全部', exact: true }).click()
  await expect(graph).toHaveAccessibleName('2024 年 Token 活动，每周')
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-12-30 至 2024-12-31 · 120 Token')
  await expect(summary.locator('dd')).toHaveText(['2', '120', '—'])
  expect(catalogs).toBe(1)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('Token usage: ranges update all five metrics and the visible dates, even across New Year', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const now = new Date('2025-01-02T12:00:00').getTime()
  const sample = (day: string, outputTokens: number, seconds: number) => ({
    time: new Date(day + 'T00:00:00').getTime(), outputTokens, durationMs: seconds * 1000,
    model: 'private-model', session: 'private-session', firstToken: null, speed: null,
    uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
  })
  const data = [
    sample('2024-12-02', 1010, 9), sample('2024-12-04', 300, 8), sample('2024-12-26', 60, 6),
    sample('2024-12-27', 70, 5), sample('2024-12-28', 80, 4), sample('2024-12-29', 90, 3),
    sample('2024-12-30', 100, 2), sample('2024-12-31', 110, 1), sample('2025-01-01', 10, 1),
    sample('2025-01-02', 20, 1),
  ]
  const queries: StudioApi['usageSummary'][0][] = []
  const prices = Promise.withResolvers<void>()
  let catalogs = 0
  await alice.route('**/spark/usagePricing', async route => {
    catalogs++
    await prices.promise
    const rates = { 'private-model': { input: 0, output: 0.001, cacheRead: 0, cacheWrite: 0, request: 0 } }
    await route.fulfill({ json: { rates, expiresAt: Date.now() + 86_400_000 } })
  })
  const delayed = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<void>()
  await alice.route('**/spark/usageSummary', async route => {
    const query = route.request().postDataJSON()
    queries.push(query)
    const pause = query.days === 30 && queries.length === 2
    if (pause) {
      delayed.resolve()
      await release.promise
    }
    await route.fulfill({ json: ownerUsageSummary(data, query.days, 0, now) })
    if (pause) settled.resolve()
  })
  await navigate(alice, 'Token 用量')
  const usage = alice.getByRole('region', { name: 'Token 用量' })
  const ranges = usage.getByRole('group', { name: '统计范围' })
  const metrics = usage.locator('.spark-usage-metrics strong')
  const summary = usage.getByRole('region', { name: '用量汇总' })
  const graph = usage.getByRole('slider')
  const years = usage.getByRole('combobox', { name: '活动年份' })
  await expect(ranges.getByRole('button')).toHaveText(['今天', '近 7 天', '近 30 天', '全部'])
  await expect(metrics).toHaveText(['1850', '1010', '9 秒', '8 天', '8 天'])
  await expect(years).toBeVisible()
  await expect(usage).not.toContainText(/private-|个人会话|好友任务|用量明细|导出|CSV/)
  await expect(summary.locator('dd')).toHaveText(['10', '1,850', '—'])
  await expect(summary).toContainText('正在更新价格')
  await ranges.getByRole('button', { name: '近 30 天' }).click()
  await delayed.promise
  await expect(usage.getByRole('status')).toHaveText('正在统计用量…')
  await expect(metrics).toHaveCount(0)
  await expect(graph).toHaveCount(0)
  await expect(summary).toHaveCount(0)
  await ranges.getByRole('button', { name: '近 7 天' }).click()
  await expect(metrics).toHaveText(['480', '110', '5 秒', '7 天', '7 天'])
  prices.resolve()
  await expect(summary.locator('strong')).toHaveText('$0.48')
  await expect(summary.locator('dd')).toHaveText(['7', '480', '—'])
  release.resolve()
  await settled.promise
  await expect(years).toHaveCount(0)
  await expect(graph).toHaveAttribute('aria-valuemax', '7')
  await expect(graph).toHaveAttribute('aria-valuetext', '2025-01-02 · 20 Token')
  await capture(alice, 'usage-seven')
  await graph.press('Home')
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-12-27 · 70 Token')
  await graph.press('ArrowRight')
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-12-28 · 80 Token')
  await usage.getByRole('button', { name: '每周' }).click()
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-12-30 至 2025-01-02 · 240 Token')
  await graph.press('Home')
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-12-27 至 2024-12-29 · 240 Token')
  await usage.getByRole('button', { name: '累计总量' }).click()
  await expect(graph).toHaveAttribute('aria-valuetext', '2025-01-02 · 480 Token')
  await ranges.getByRole('button', { name: '今天' }).click()
  await expect(metrics).toHaveText(['20', '20', '1 秒', '1 天', '1 天'])
  await expect(summary.locator('strong')).toHaveText('$0.02')
  await expect(summary.locator('dd')).toHaveText(['1', '20', '—'])
  await expect(graph).toHaveAttribute('aria-valuemax', '1')
  await expect(graph).toHaveAttribute('aria-valuetext', '2025-01-02 · 20 Token')
  expect(await graph.locator('polyline').evaluate(n => (n as SVGPolylineElement).getTotalLength())).toBeGreaterThan(0)
  await ranges.getByRole('button', { name: '近 30 天' }).click()
  await expect(metrics).toHaveText(['840', '300', '8 秒', '8 天', '8 天'])
  await expect(summary.locator('strong')).toHaveText('$0.84')
  await expect(summary.locator('dd')).toHaveText(['9', '840', '—'])
  await expect(graph).toHaveAttribute('aria-valuemax', '30')
  await expect(graph).toHaveAttribute('aria-valuetext', '2025-01-02 · 840 Token')
  await graph.press('Home')
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-12-04 · 300 Token')
  await usage.getByRole('button', { name: '每天' }).click()
  await alice.setViewportSize({ width: 320, height: 820 })
  // Resize can leave the native drawer covering the earliest bars until its transition finishes.
  await graph.click({ position: { x: 4, y: 4 } })
  await expect(usage.getByRole('tooltip')).toHaveText('2024-12-04 · 300 Token')
  await graph.press('Escape')
  await capture(alice, 'usage-thirty-narrow')
  expect(await usage.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await ranges.getByRole('button', { name: '全部' }).click()
  await expect(metrics).toHaveText(['1850', '1010', '9 秒', '8 天', '8 天'])
  await expect(years).toBeVisible()
  await expect(summary.locator('strong')).toHaveText('$1.85')
  expect(catalogs).toBe(1)
  expect(queries).toEqual([0, 30, 7, 1, 30, 0].map(days => ({ days })))
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('original workspace: native question, settings, session tools and built-in Token usage', async ({ pair }) => {
  const { alice, calls, errors, titleCalls } = pair
  await expect(button(alice, '插件')).toBeVisible()
  await expect(alice.locator('[data-slot="sidebar.brand.mark"] img[src="/spark.svg"]')).toBeVisible()
  await expect(alice.locator('[data-slot="conversation.hero.brand.mark"] img[src="/spark.svg"]')).toBeVisible()
  await expect(alice.locator('[data-slot="sidebar.brand.name"]')).toHaveText('Spark Harness')
  await expect(alice.getByText('需要我帮你做什么？', { exact: true })).toBeVisible()
  await navigate(alice, '设置')
  await openModels(alice)
  await expect(alice.getByText('添加模型提供商', { exact: true })).toBeVisible()
  await expect(alice.locator('body')).not.toContainText(/DeepSeek Harness|DeepSeek API|插件市场|上传 Session Log/)
  await capture(alice, 'settings')
  await button(alice, '设备管理').click()
  await expect(alice.locator('.spark-mobile')).toContainText('请先登录 Spark')
  await expect(button(alice, '远程连接')).toHaveCount(0)
  await expect(button(alice, '手机连接')).toHaveCount(0)
  await expect(button(alice, '复制链接')).toHaveCount(0)
  await expect(alice.locator('body')).not.toContainText('DeepSeek Harness')
  await alice.keyboard.press('Escape')
  await personal(alice, '请帮我确认地点')
  await expect(alice.getByRole('heading', { name: '选择见面地点' })).toBeVisible({ timeout: 45000 })
  await alice.getByRole('radio', { name: '书店' }).click()
  await button(alice, '提交').click()
  await expect(alice.getByText('地点定在书店。', { exact: true }).first()).toBeVisible()
  await expect(alice.getByRole('tab', { name: '轨迹' })).toBeVisible()
  await expect(alice).toHaveTitle(/确认地点与安排.*Spark Harness$/)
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
  const usage = await openUsage(alice)
  await capture(alice, 'usage')
  await usage.getByRole('button', { name: '近 7 天', exact: true }).click()
  await expect(usage.getByRole('slider')).toHaveAttribute('aria-valuemax', '7')
  await expect(usage.getByRole('button', { name: '累计 Token 数，60 Token' })).toBeVisible()
  const peer = await alice.evaluate(async () => {
    const response = await fetch('/spark/usage', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-spark-client': '1' },
      body: JSON.stringify({ channel: 'peer', days: 0 }) })
    return response.json()
  })
  expect(peer.totals.requests).toBe(0)
  expect(peer).not.toHaveProperty('activity')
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

test('Token usage activity: calendar, weekly and cumulative views, narrow layouts and recovery', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const now = new Date('2024-12-18T12:00:00').getTime()
  const sample = (time: number, outputTokens: number) => ({
    time, outputTokens, session: 'private-session', model: 'deepseek-chat', durationMs: 3660000,
    firstToken: null, speed: null, uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
  })
  const data = [
    sample(new Date('2023-12-31T12:00:00').getTime(), 11),
    sample(new Date('2024-02-29T12:00:00').getTime(), 20),
    ...Array.from({ length: 99 }, (_, i) => sample(new Date(2024, 8, i + 1, 12).getTime(), (i * 79 % 140) ** 2)),
    sample(new Date('2024-12-17T12:00:00').getTime(), 20000), sample(now, 10000),
  ]
  const totalTokens = data.reduce((sum, row) => sum + row.outputTokens, 0)
  const total = totalTokens.toLocaleString('zh-CN')
  const release = Promise.withResolvers<void>()
  let state = 'ready'
  let reads = 0
  await alice.route('**/spark/usageSummary', async route => {
    reads++
    const query = route.request().postDataJSON()
    expect(query).toEqual({ days: 0 })
    if (state === 'error') {
      await release.promise
      return route.fulfill({ status: 503, json: { message: '无法读取用量' } })
    }
    if (state === 'locked') return route.fulfill({ status: 403, body: 'Forbidden' })
    return route.fulfill({ json: ownerUsageSummary(state === 'ready' ? data : [], query.days, Number(state === 'partial'), now) })
  })
  await navigate(alice, 'Token 用量')
  const usage = alice.getByRole('region', { name: 'Token 用量' })
  const metrics = usage.getByRole('group', { name: '全部时间' })
  const summary = usage.getByRole('region', { name: '用量汇总' })
  await expect(summary.locator('dd')).toHaveText([String(data.length), total, '—'])
  await expect(summary).toContainText('内置价格')
  await expect(metrics.locator('span')).toHaveText(['累计 Token 数', 'Token 用量峰值', '最长任务用时', '最长连续天数', '当前连续天数'])
  await expect(metrics.locator('strong')).toHaveText([/万$/, '2万', '1 小时 1 分', '98 天', '2 天'])
  const graph = usage.getByRole('slider')
  await expect(graph).toHaveAttribute('aria-valuemax', '353')
  await expect(usage.locator('[data-level="future"]')).toHaveCount(13)
  await expect(usage.locator('.spark-activity-months span')).toHaveCount(12)
  const initialReads = reads
  await capture(alice, 'usage-activity')
  await metrics.getByRole('button', { name: /累计 Token 数/ }).click()
  await expect(alice.getByRole('tooltip')).toContainText(total)
  await alice.keyboard.press('Escape')
  await graph.focus()
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-12-18 · 10,000 Token')
  await graph.press('ArrowUp')
  await expect(usage.getByRole('tooltip')).toHaveText('2024-12-17 · 20,000 Token')
  await graph.press('Home')
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-01-01 · 0 Token')
  await graph.press('ArrowRight')
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-01-08 · 0 Token')
  await usage.getByRole('button', { name: '每周' }).click()
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-12-16 至 2024-12-18 · 30,000 Token')
  await capture(alice, 'usage-week')
  await usage.getByRole('button', { name: '累计总量' }).click()
  await expect(graph).toHaveAttribute('aria-valuetext', '2024-12-18 · ' + total + ' Token')
  await capture(alice, 'usage-cumulative')
  await usage.getByRole('combobox', { name: '活动年份' }).selectOption('2023')
  await expect(graph).toHaveAttribute('aria-valuetext', '2023-12-31 · 11 Token')
  await usage.getByRole('button', { name: '每天' }).click()
  await expect(graph).toHaveAttribute('aria-valuemax', '365')
  expect(reads).toBe(initialReads)
  await usage.getByRole('combobox', { name: '活动年份' }).selectOption('2024')
  await alice.emulateMedia({ colorScheme: 'dark' })
  await expect(alice.locator('body[data-ds-dark-theme]')).toHaveCount(1)
  await capture(alice, 'usage-dark')
  for (const width of [390, 320]) {
    await alice.setViewportSize({ width, height: 844 })
    // Wait for the native drawer's resize animation to clear the first cell.
    await graph.click({ position: { x: 4, y: 4 }, trial: true, timeout: 5000 })
    await capture(alice, 'usage-narrow-' + width)
    await expect(summary.locator('dd')).toHaveText([String(data.length), total, '—'])
    expect(await usage.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    const months = await usage.locator('.spark-activity-months').boundingBox()
    const plot = await graph.boundingBox()
    expect(months!.height).toBeLessThan(22)
    await expect(usage.locator('.spark-activity-months span:visible')).toHaveCount(width === 320 ? 6 : 12)
    expect(plot!.width).toBe(months!.width)
    expect(plot!.x).toBe(months!.x)
    await graph.click({ position: { x: 4, y: 4 } })
    await expect(usage.getByRole('tooltip')).toHaveText('2024-01-01 · 0 Token')
    await graph.press('Escape')
  }
  const refresh = usage.getByRole('button', { name: '刷新', exact: true })
  const body = usage.locator('.spark-usage-body')
  const height = await body.evaluate(node => node.clientHeight)
  const previous = await body.evaluateHandle(node => node.querySelectorAll('.spark-usage-metrics, [role="slider"], .spark-usage-summary'))
  state = 'error'
  const pending = alice.waitForRequest('**/spark/usageSummary')
  await refresh.click()
  await pending
  await expect(usage).toHaveAttribute('aria-busy', 'true')
  await expect(refresh).toBeDisabled()
  await expect(usage.getByRole('status')).toHaveCount(0)
  await expect(metrics.locator('strong')).toHaveCount(5)
  await expect(graph).toBeVisible()
  await expect(summary.locator('dd')).toHaveText([String(data.length), total, '—'])
  expect(await body.evaluate(node => node.clientHeight)).toBe(height)
  release.resolve()
  await expect(usage.getByRole('alert')).toHaveText('无法读取用量（仍显示上次数据）')
  await expect(usage).toHaveAttribute('aria-busy', 'false')
  await expect(refresh).toBeEnabled()
  expect(await previous.evaluate(nodes => Array.from(nodes, node => node.isConnected))).toEqual([true, true, true])
  await expect(summary.locator('dd')).toHaveText([String(data.length), total, '—'])
  await expect(usage.getByText('此期间暂无用量')).toHaveCount(0)

  state = 'ready'
  data.push(sample(now, 1))
  await refresh.click()
  await expect(summary.locator('dd')).toHaveText([String(data.length), (totalTokens + 1).toLocaleString('zh-CN'), '—'])
  await expect(usage.getByRole('alert')).toHaveCount(0)
  expect(reads).toBe(initialReads + 2)

  for (state of ['locked', 'partial', 'empty']) {
    await refresh.click()
    if (state === 'empty') {
      await expect(usage.getByRole('status')).toHaveText('此期间暂无用量')
      await expect(usage.getByRole('alert')).toHaveCount(0)
      expect(await usage.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    } else {
      await expect(usage.getByRole('alert')).toContainText(state === 'locked' ? '请重新启动 Spark Harness 桌面' : '统计可能不完整')
      await expect(usage.getByText('此期间暂无用量')).toHaveCount(0)
    }
    await expect(metrics).toHaveCount(0)
    await expect(graph).toHaveCount(0)
    await expect(summary).toHaveCount(0)
    await expect(usage.getByText('Token 合计')).toHaveCount(0)
    await expect(usage.getByRole('button', { name: '导出 CSV' })).toHaveCount(0)
  }
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('access requests: decide on desktop without opening a conversation, then grant only the reverse direction', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const bob = await pair.openBob()
  await Promise.all([signIn(pair.relay, alice, 'alice', '小栀'), signIn(pair.relay, bob, 'bob', '林屿')])
  await connect(alice, bob, 'bob')
  const requests: StudioApi['accessRequest'][0][] = []
  const grants: StudioApi['taskAccess'][0][] = []
  const sends: StudioApi['send'][0][] = []
  const reads: string[] = []
  for (const page of [alice, bob]) {
    page.on('request', request => {
      const path = new URL(request.url()).pathname
      if (path === '/spark/accessRequest') requests.push(request.postDataJSON())
      if (path === '/spark/taskAccess') grants.push(request.postDataJSON())
      if (path === '/spark/send') sends.push(request.postDataJSON())
      if (path === '/spark/read' || (page === bob && path === '/spark/history')) reads.push(path)
    })
  }
  async function situation(page: Page) {
    const origin = new URL(page.url()).origin
    const state = await page.request.post(origin + '/spark/state', {
      data: {}, headers: { origin, 'x-spark-client': '1' },
    })
    expect(state.ok()).toBe(true)
    const { team }: StudioApi['state'][1] = await state.json()
    const friend = team.snapshot!.friends[0]
    expect(team.pending).toEqual([])
    expect(friend).toMatchObject({ last: null, unread: 0 })
    return friend
  }
  await agentEntry(alice, 'bob').press('Enter')
  const apply = button(alice, '申请访问')
  await expect(apply).toBeFocused()
  await expect(field(alice, '消息')).toHaveCount(0)
  await expect(button(alice, '发送消息')).toHaveCount(0)
  await capture(alice, 'request-start')
  await apply.press('Enter')
  await expect(alice.getByText('已申请，等待对方同意', { exact: true })).toHaveCount(1)
  await expect(apply).toHaveCount(0)
  const received = button(bob, '好友申请')
  await expect(received).toHaveAccessibleDescription('1 条收到的申请')
  await expect(bob.getByRole('dialog')).toHaveCount(0)
  await expect(bob.getByRole('log')).toHaveCount(0)
  await expect(button(bob, '未读')).toHaveCount(0)
  const first = await situation(bob)
  const { friendshipId } = first
  expect(first.agentAccess).toMatchObject({ allowed: false, canAsk: false })
  expect(requests).toEqual([{ action: 'request', peer: 'bob', revision: 0, friendshipId }])
  expect(grants).toEqual([])
  await received.click()
  const list = bob.getByRole('dialog', { name: '好友申请' })
  await expect(list.getByRole('tab', { name: '收到的' })).toHaveAttribute('aria-selected', 'true')
  const row = list.getByRole('group', { name: '@alice' })
  await expect(row).toContainText('小栀')
  await expect(row.getByRole('button', { name: '同意' })).toHaveCount(0)
  await capture(bob, 'request-inbox')
  await row.getByRole('button', { name: '查看申请' }).press('Enter')
  const review = bob.getByRole('dialog', { name: '访问申请' })
  await expect(review).toBeVisible()
  await expect(bob.getByRole('dialog')).toHaveCount(1)
  await expect(review).toContainText('小栀')
  await expect(review.getByRole('switch')).toHaveCount(0)
  await expect(button(bob, '允许访问')).toHaveAccessibleDescription(/信任.*完全访问.*单向.*@alice.*无需逐次确认.*模型.*工具.*读写本机工作区.*费用由我承担.*资料.*随时撤销.*无法撤销/)
  await expect(button(bob, '允许访问')).not.toBeFocused()
  await bob.keyboard.press('Enter')
  await capture(bob, 'request-decision')
  expect(grants).toEqual([])
  await button(bob, '拒绝').click()
  await expect(review).toHaveCount(0)
  await expect(alice.getByText('对方已拒绝访问申请')).toBeVisible()
  await expect(apply).toHaveCount(0)
  await expect(received.locator('.spark-count')).toHaveCount(0)
  expect(first.accessRequest?.incoming).toBeTruthy()
  expect(requests[1]).toEqual({ action: 'decline', peer: 'alice', revision: 0, friendshipId, requestId: first.accessRequest!.incoming })
  expect(grants).toEqual([])
  expect(reads).toEqual([])
  expect(sends).toEqual([])
  expect(calls).toEqual([])

  await agentEntry(bob, 'alice').click()
  await button(bob, '申请访问').click()
  await expect(button(alice, '查看申请')).toBeVisible()
  await expect(alice.getByRole('dialog')).toHaveCount(0)
  const reverse = await situation(alice)
  expect(reverse.accessRequest).toEqual({ outgoing: 'declined', incoming: expect.any(String) })
  await button(alice, '查看申请').click()
  await expect(button(alice, '允许访问')).toHaveAccessibleDescription(/@bob/)
  await button(alice, '允许访问').click()
  await expect(alice.getByRole('dialog')).toHaveCount(0)
  await expect(field(bob, '消息')).toBeEditable()
  await expect(field(alice, '消息')).toHaveCount(0)
  expect(grants).toEqual([{ peer: 'bob', revision: 0, friendshipId, allowed: true, requestId: reverse.accessRequest!.incoming }])
  expect((await situation(bob)).agentAccess).toMatchObject({ allowed: false, canAsk: true })
  expect((await situation(alice)).agentAccess).toMatchObject({ allowed: true, canAsk: false })
  expect(sends).toEqual([])
  expect(calls).toEqual([])
  await send(bob, '帮我确认会议日期。')
  await expect(chat(bob, '周五下午见。')).toBeVisible()
  await field(bob, '消息').fill('保留不发送')
  await button(alice, '聊天设置').click()
  await access(alice).click()
  await expect(access(alice)).not.toBeChecked()
  await expect(field(bob, '消息')).toBeDisabled()
  await expect(field(bob, '消息')).toHaveValue('保留不发送')
  await expect(button(bob, '发送消息')).toHaveCount(0)
  await button(bob, '申请访问').click()
  await expect(bob.getByText('已申请，等待对方同意')).toBeVisible()
  expect(requests.slice(2)).toEqual([0, 2].map(revision => ({ action: 'request', peer: 'alice', friendshipId, revision })))
  await expect(access(alice)).toHaveCount(0)
  await alice.keyboard.press('Escape')
  await button(alice, '查看申请').click()
  await button(alice, '允许访问').click()
  await expect(field(bob, '消息')).toBeEditable()
  await expect(button(bob, '发送消息')).toBeDisabled()
  await field(bob, '消息').press('Enter')
  await expect(field(bob, '消息')).toHaveValue('保留不发送')
  expect(sends).toHaveLength(1)
  expect(calls).toHaveLength(1)
  expect(errors).toEqual([])
})
