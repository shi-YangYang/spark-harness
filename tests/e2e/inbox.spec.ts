import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Locator, Page } from '@playwright/test'
import { TeamClient } from '../../src/shared/team.ts'
import type { StudioApi } from '../../src/shared/studio.ts'
import { presetTurn, selectPreset } from './preset-chat.ts'
import { test, expect } from './team-fixture.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const agentEntry = (page: Page, handle: string) => button(page, '打开 @' + handle + ' 的 Agent 聊天')

async function contactCount(contact: Locator, count: number, kind: 'unread' | 'pending' = 'unread') {
  const label = kind === 'unread' ? count + ' 条未读' : '任务队列 ' + count
  const badge = contact.getByTitle(label, { exact: true })
  await expect(badge).toBeVisible()
  await expect(badge).toHaveText(count > 99 ? '99+' : String(count))
  await expect(contact).toHaveAccessibleDescription(new RegExp('，' + label + '(，|$)'))
}

async function capture(page: Page, file: string, animations: 'disabled' | 'allow' = 'disabled') {
  if (process.env.SPARK_SHOTS) {
    await page.screenshot({ path: join(process.env.SPARK_SHOTS, file + '.png'), animations })
  }
}

// Senders use the exported team client, not the UI of the receiving browser.
async function contacts(page: Page) {
  const origin = new URL(page.url()).origin
  async function post<K extends keyof StudioApi>(method: K, data: StudioApi[K][0]): Promise<StudioApi[K][1]> {
    const response = await page.request.post(origin + '/spark/' + method, {
      data, headers: { origin, 'x-spark-client': '1' },
    })
    expect(response.ok(), method).toBe(true)
    return response.json()
  }
  const state = async () => (await post('state', {})).team
  const relay = (await state()).relay
  const guest = new TeamClient(relay)
  async function register(handle: string, displayName: string, password: string = randomUUID()) {
    const account = await guest.register({ handle, displayName, password })
    return new TeamClient(relay, account.token)
  }
  return { post, state, register, guest, relay }
}

async function inbox(page: Page, open = true) {
  const { post, state, register, guest, relay } = await contacts(page)
  const password = randomUUID()
  await post('register', { handle: 'alpha', displayName: '阿青', password })
  let secondary: TeamClient | undefined
  async function add(handle: string, displayName: string) {
    const remote = await register(handle, displayName)
    await remote.friend('request', 'alpha')
    await post('friend', { handle, action: 'accept' })
    const current = async () => (await state()).snapshot?.friends.find(f => f.handle === handle)
    const friendshipId = (await current())!.friendshipId
    return {
      unread: async () => (await current())?.unread,
      // Seed incoming Agent messages without starting a local responder. The
      // grant belongs to a separate, controlled login, not the browser's host.
      async grantElsewhere() {
        secondary ??= new TeamClient(relay, (await guest.login({ handle: 'alpha', password })).token)
        const revision = (await current())!.agentAccess!.revision
        const grant = await secondary.taskAccess(handle, friendshipId, true, revision)
        await expect.poll(async () => (await current())?.agentAccess).toMatchObject({
          allowed: true, revision: grant.revision, onThisDevice: false,
        })
      },
      async grant() {
        const revision = (await current())!.agentAccess!.revision
        await post('taskAccess', { peer: handle, friendshipId, allowed: true, revision })
        await expect.poll(async () => (await state()).localTaskAccess).toContain(friendshipId)
      },
      async allow(enabled: boolean) {
        const access = (await current())!.agentAccess!
        const grant = await remote.taskAccess('alpha', friendshipId, enabled, access.canAskRevision!)
        await expect.poll(async () => (await current())?.agentAccess).toMatchObject({
          canAsk: enabled, canAskRevision: grant.revision,
        })
      },
      remove: () => remote.friend('remove', 'alpha'),
      request: () => remote.friend('request', 'alpha'),
      receive: async (text: string) => remote.send({
        to: 'alpha', friendshipId, text, kind: 'ask', clientId: randomUUID(),
        taskRevision: (await current())!.agentAccess!.revision,
      }),
      ask: async (text: string) => post('send', {
        peer: handle, friendshipId, text, kind: 'ask', clientId: randomUUID(),
        taskRevision: (await current())!.agentAccess!.canAskRevision,
      }),
      reply: (replyTo: number, text: string) => remote.send({
        to: 'alpha', friendshipId, text, kind: 'reply', replyTo, clientId: randomUUID(),
      }),
      history: () => remote.history('alpha'),
    }
  }
  const beta = await add('beta', '何知夏')
  const coco = await add('coco', '小周')
  if (open) {
    if (!await button(page, '好友').isVisible()) await button(page, '打开侧边栏').click()
    await button(page, '好友').click()
  }
  return { beta, coco, state, add }
}

test('first contact: copy only my account, recover from a blocked write and add a friend', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { register } = await contacts(alice)
  const beta = await register('beta', '小林')
  const writes: string[] = []
  await alice.exposeFunction('recordCopy', (value: string) => {
    writes.push(value)
    if (writes.length > 1) throw new Error('Clipboard unavailable')
  })
  await alice.evaluate(() => {
    // Intercept both paths in the host primitive, including its legacy fallback.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: Reflect.get(window, 'recordCopy') } })
    document.execCommand = () => false
  })
  const handle = 'design_team_and_qa_members_v2001'
  await button(alice, '好友').click()
  await button(alice, '注册账号').click()
  await alice.getByLabel('账号', { exact: true }).fill(handle)
  await alice.getByLabel('昵称', { exact: true }).fill('林雪')
  await alice.getByLabel('密码', { exact: true }).fill('fixture-password')
  await button(alice, '注册并登录').click()
  await expect(alice.getByText('@' + handle, { exact: true })).toBeVisible()
  const add = button(alice, '添加好友')
  await expect(add).toHaveCount(1)
  expect(writes).toEqual([])
  await button(alice, '复制账号').press('Enter')
  await expect(button(alice, '已复制')).toBeVisible()
  expect(writes).toEqual(['@' + handle])
  await button(alice, '我的账号').click()
  const profile = alice.getByRole('dialog', { name: '我的账号' })
  await profile.getByRole('button', { name: '复制账号' }).click()
  await expect(profile.getByRole('alert')).toContainText('手动复制')
  await profile.getByText('@' + handle, { exact: true }).click()
  expect(await alice.evaluate(() => window.getSelection()?.toString())).toBe('@' + handle)
  const logout = button(alice, '退出登录')
  const cancel = button(alice, '取消')
  await logout.press('Enter')
  await expect(cancel).toBeFocused()
  await alice.route('**/spark/logout', route => route.fulfill({ status: 503, json: { message: '暂时无法退出' } }), { times: 1 })
  await button(alice, '确认退出').click()
  const failure = alice.getByRole('dialog', { name: '退出团队账号？' }).getByRole('alert')
  await expect(failure).toHaveText('暂时无法退出')
  await expect(failure).toBeFocused()
  await cancel.press('Enter')
  await expect(logout).toBeFocused()
  await expect(profile.getByRole('alert')).toHaveCount(0)
  await alice.keyboard.press('Escape')

  await add.click()
  const input = alice.getByLabel('好友账号', { exact: true })
  await expect(input).toBeFocused()
  await input.fill('@@BETA')
  expect(await input.evaluate(node => node.matches(':invalid'))).toBe(true)
  await input.fill(' @BETA ')
  await input.press('Enter')
  const requests = alice.getByRole('dialog', { name: '好友申请' })
  await expect(requests.getByRole('status')).toBeFocused()
  await alice.keyboard.press('Enter')
  await expect(requests.getByRole('tabpanel')).toContainText('@beta')
  await expect(requests.getByRole('button', { name: '打开 Agent 聊天' })).toHaveCount(0)
  await alice.keyboard.press('Escape')
  await expect(add).toBeFocused()
  await beta.friend('accept', handle)
  await expect(agentEntry(alice, 'beta')).toBeVisible()
  await expect(add).toBeVisible()
  await expect(alice.getByRole('log')).toHaveCount(0)
  expect(writes).toEqual(['@' + handle, '@' + handle])
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('accepted requests: only an explicit action opens chat for the same friendship', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { register, post, state } = await contacts(alice)
  await post('register', { handle: 'alpha', displayName: '小林', password: randomUUID() })
  const beta = await register('beta', '小夏')
  const coco = await register('coco', '小夏')
  await beta.friend('request', 'alpha')
  await coco.friend('request', 'alpha')
  await button(alice, '好友').click()
  await button(alice, '好友申请').click()
  const requests = alice.getByRole('dialog', { name: '好友申请' })
  const row = (handle: string) => requests.getByRole('group', { name: '@' + handle })
  const accept = (handle: string) => row(handle).getByRole('button', { name: '同意' })
  const open = requests.getByRole('button', { name: '打开 Agent 聊天' })
  await expect(row('coco')).toBeVisible()
  await accept('beta').press('Enter')
  await expect(open).toHaveAccessibleDescription('打开 @beta 的 Agent 聊天')
  await expect(row('coco')).toBeFocused()
  await alice.keyboard.press('Enter')
  await expect(accept('coco')).toBeEnabled()
  await beta.friend('remove', 'alpha')
  await expect(open).toHaveCount(0)
  await beta.friend('request', 'alpha')
  await post('friend', { action: 'accept', handle: 'beta' })
  await expect(agentEntry(alice, 'beta')).toBeVisible()
  await expect(open).toHaveCount(0)

  await accept('coco').press('Enter')
  await expect(open).toHaveAccessibleDescription('打开 @coco 的 Agent 聊天')
  await expect(requests.getByRole('status')).toBeFocused()
  await alice.keyboard.press('Enter')
  const { friendshipId } = (await coco.snapshot()).friends[0]
  const grant = await coco.taskAccess('alpha', friendshipId, true, 0)
  await expect.poll(async () => (await state()).snapshot?.friends.find(f => f.handle === 'coco')?.agentAccess?.canAsk).toBe(true)
  const original = await post('send', {
    peer: 'coco', friendshipId, kind: 'ask', text: '你好呀', clientId: randomUUID(), taskRevision: grant.revision,
  })
  await coco.send({ to: 'alpha', friendshipId, kind: 'reply', text: '你好', replyTo: original.id, clientId: randomUUID() })
  await contactCount(agentEntry(alice, 'coco'), 1)
  await expect(alice.getByRole('log')).toHaveCount(0)
  await alice.keyboard.press('Tab')
  await expect(open).toBeFocused()
  await alice.keyboard.press('Enter')
  await expect(requests).toHaveCount(0)
  await expect(alice.locator('.spark-chat header')).toContainText('@coco')
  await expect(alice.getByLabel('消息', { exact: true })).toBeFocused()
  await expect(alice.getByRole('article', { name: '@coco 的 Agent' })).toContainText('你好')
  expect((await state()).localTaskAccess).toEqual([])
  expect((await coco.history('alpha')).messages).toHaveLength(2)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('share sign-in: cancel, retry and choose a friend without leaving the answer or reading messages', async ({ pair }) => {
  const { alice, replies, calls, errors } = pair
  const { register, state } = await contacts(alice)
  const secret = randomUUID()
  const alpha = await register('alpha', '小林', secret)
  const beta = await register('beta', '小夏')
  await beta.friend('request', 'alpha')
  await alpha.friend('accept', 'beta')
  const { friendshipId } = (await alpha.snapshot()).friends[0]
  const { revision } = await beta.taskAccess('alpha', friendshipId, true, 0)
  const original = await alpha.send({ to: 'beta', friendshipId, text: '先前的问题', kind: 'ask', taskRevision: revision, clientId: randomUUID() })
  await beta.send({ to: 'alpha', friendshipId, text: '未读回复', kind: 'reply', replyTo: original.id, clientId: randomUUID() })

  const text = '预留三把椅子。'
  replies.push(text)
  await presetTurn(alice, '明天会场怎么布置？', text)
  const share = button(alice, '发给好友 Agent')
  const picker = alice.getByRole('dialog', { name: '发给好友 Agent' })
  const trigger = picker.getByRole('button', { name: '登录团队' })
  const login = alice.getByRole('dialog', { name: '登录团队' })
  const account = login.getByLabel('账号', { exact: true })
  const password = login.getByLabel('密码', { exact: true })
  await share.press('Enter')
  await trigger.press('Enter')
  await expect(account).toBeFocused()
  await password.fill('temporary-input')
  await alice.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(password).toHaveValue('')
  await account.fill('alpha')
  await password.fill('temporary-input')
  await password.press('Enter')
  await expect(login.getByRole('alert')).toBeFocused()
  await login.getByRole('button', { name: '关闭' }).click()
  await expect(trigger).toBeFocused()
  await trigger.press('Enter')
  await expect(password).toHaveValue('')
  await account.fill('alpha')
  await password.fill(secret)
  await password.press('Enter')
  await expect(picker.getByRole('textbox', { name: '搜索好友' })).toBeFocused()
  await expect(alice.getByText(text, { exact: true }).first()).toBeVisible()
  await expect(agentEntry(alice, 'beta')).toHaveCount(0)
  await expect(alice.locator('.spark-chat')).toHaveCount(0)
  expect((await state()).snapshot?.friends[0].unread).toBe(1)
  await button(alice, '选择 @beta').click()
  await expect(alice.getByLabel('消息', { exact: true })).toHaveValue(text)
  expect((await beta.history('alpha')).messages).toHaveLength(2)
  expect(calls).toHaveLength(1)
  expect(errors).toEqual([])
})

test('share recipients show complete accounts for namesakes in the picker and chat header', async ({ pair }) => {
  const { alice, replies } = pair
  const { add } = await inbox(alice, false)
  const prefix = 'design_team_and_qa_members_v200'
  const name = '设计评审组 · 林夏'
  const first = await add(prefix + '1', name)
  const other = await add(prefix + '2', name)
  await first.allow(true)
  await button(alice, '好友').click()
  await agentEntry(alice, prefix + '1').click()
  await alice.getByLabel('消息', { exact: true }).fill('原来的草稿')
  await button(alice, '新建会话').last().click()
  await alice.setViewportSize({ width: 320, height: 568 })
  const text = '周五上午九点碰面。'
  replies.push(text)
  await presetTurn(alice, '帮我约个时间', text)
  await button(alice, '发给好友 Agent').click()
  const picker = alice.getByRole('dialog', { name: '发给好友 Agent' })
  const search = picker.getByRole('textbox', { name: '搜索好友' })
  const recipient = (suffix: string) => button(alice, '选择 @' + prefix + suffix)
  await expect(search).toBeFocused()
  await search.fill('找不到的昵称')
  await expect(picker.getByRole('status')).toContainText('没有找到好友')
  await search.fill('林夏')
  await expect(picker.getByRole('button', { name: /^选择 @/ })).toHaveCount(2)
  await expect(recipient('2')).toBeDisabled()
  await expect(recipient('2')).toContainText('对方尚未授权')
  for (const suffix of ['1', '2']) {
    const handle = recipient(suffix).getByText('@' + prefix + suffix, { exact: true })
    await expect(handle).toBeVisible()
    expect(await handle.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await search.fill('@' + prefix + '2')
  await search.press('ArrowDown')
  await expect(search).toBeFocused()
  await search.fill('@' + prefix.toUpperCase() + '1')
  await search.press('ArrowDown')
  await expect(recipient('1')).toBeFocused()
  await recipient('1').press('ArrowUp')
  await expect(search).toBeFocused()
  await search.press('ArrowDown')
  await alice.keyboard.press('Enter')
  await expect(picker).toContainText('@' + prefix + '1 的 Agent 聊天已有草稿')
  await button(alice, '替换草稿').click()
  const account = alice.locator('.spark-chat header .spark-identity small')
  await expect(account).toBeVisible()
  await expect(account).toHaveText('@' + prefix + '1')
  await expect(alice.locator('.spark-editor')).not.toContainText(/直接发给|@/)
  const task = alice.getByLabel('消息', { exact: true })
  await expect(task).toHaveValue(text)
  expect((await first.history()).messages).toHaveLength(0)
  await task.press('Enter')
  await expect.poll(async () => (await first.history()).messages).toMatchObject([{ text, kind: 'ask' }])
  await expect(task).toHaveValue('')
  expect((await other.history()).messages).toHaveLength(0)
})

function desktopSession(home: string, summary: string) {
  const dir = join(home, '.dsh', 'sessions', '_no-cwd', 'example')
  mkdirSync(dir, { recursive: true })
  const compactionId = 'example'
  const rows = [
    { type: 'session', version: 4, id: 'example', createdAt: 1, delegationDepth: 0, isSeeded: false },
    { type: 'compaction/start', seq: 0, time: 2, data: { compactionId, turn: null } },
    { type: 'compaction/summary', seq: 1, time: 3, data: { compactionId, summary: [{ type: 'text', text: summary }] } },
    { type: 'compaction/end', seq: 2, time: 4, data: { compactionId, turn: null } },
  ]
  writeFileSync(join(dir, 'session.v4.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n')
}

async function enableSummaries(page: Page) {
  await button(page, '打开运行检查').click()
  await button(page, '个人偏好').click()
  const toggle = page.getByRole('switch', { name: '好友模式带入本机 DSH 摘要' })
  await expect(toggle).toBeEnabled()
  await expect(toggle).not.toBeChecked()
  await expect(page.locator('.spark-personal')).toContainText('交给你的模型，不自动发给好友')
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(button(page, '保存')).toBeDisabled()
  await capture(page, 'friend-context-preference')
  await page.keyboard.press('Escape')
}

async function firstFriendTurn(page: Page, answer: string) {
  await selectPreset(page, '好友模式', 'spark-demo')
  await presetTurn(page, '帮我整理周末安排', answer)
  await expect(page.getByRole('heading', { name: /带入本机 DSH 的会话摘要/ })).toHaveCount(0)
}

test('friend sign-in: cancel and register in the composer, then sign in separately from Friends', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const trigger = button(alice, '登录团队')
  const login = alice.getByRole('dialog', { name: '登录团队' })
  const account = alice.getByLabel('账号', { exact: true })
  const password = alice.getByLabel('密码', { exact: true })
  const handle = 'dev-' + 'a'.repeat(28)
  const secret = randomUUID()
  const editor = alice.locator('[data-composer-input="true"]')
  const draft = '帮我问问展览几点开始？'
  const file = button(alice, '移除文件 notes.txt')
  await selectPreset(alice, '好友模式', 'spark-demo')
  await editor.focus()
  await alice.keyboard.insertText(draft)
  await alice.locator('[data-conversation-region=composer] input[type=file]').first().setInputFiles({
    name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('展览'),
  })
  await expect(file).toBeVisible()
  await trigger.press('Enter')
  await expect(account).toBeFocused()
  await password.fill('temporary-input')
  await alice.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(editor).toHaveText(draft)
  await trigger.click()
  await expect(password).toHaveValue('')
  await button(alice, '注册账号').click()
  await account.fill(' @' + handle.toUpperCase() + ' ')
  await alice.getByLabel('昵称', { exact: true }).fill('叶青')
  await password.fill(secret)
  await password.press('Enter')
  const directory = button(alice, '前往好友列表')
  await expect(directory).toBeVisible()
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText(draft)
  await expect(file).toBeVisible()

  await directory.click()
  await button(alice, '我的账号').click()
  await button(alice, '退出登录').click()
  await button(alice, '确认退出').click()
  await expect(login).toBeVisible()
  await login.getByRole('button', { name: '关闭' }).click()
  await trigger.click()
  await expect(account).toBeFocused()
  for (const invalid of ['@li', '@@lin', 'l in', 'lín', handle + 'x', '@' + handle + 'x']) {
    await account.fill(invalid)
    await expect(account).toHaveValue(invalid)
    expect(await account.evaluate(node => (node as HTMLInputElement).validationMessage)).toContain('3–32')
  }
  // This is the full 33-character form copied from the directory.
  await account.fill('@' + handle)
  await expect(account).toHaveValue('@' + handle)
  await password.fill(secret)
  await button(alice, '登录').click()
  await expect(button(alice, '添加好友')).toBeVisible()
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})

test('friend picker: ignore stale lookups, protect ambiguous drafts and route locked agents without sending', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const select = button(alice, '选择好友 Agent')
  const editor = alice.locator('[data-composer-input="true"]')
  const placeholder = alice.locator('[data-composer-placeholder]')
  const queries: string[][] = []
  const delayed = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<void>()
  await alice.route('**/spark/friendRecipient', async route => {
    queries.push(Object.keys(route.request().postDataJSON()))
    if (queries.length === 1) return route.fulfill({ status: 503, json: { message: '查询失败', code: 'offline' } })
    if (queries.length === 2) {
      delayed.resolve()
      await release.promise
      await route.fulfill({ json: { status: 'unavailable' } })
      settled.resolve()
      return
    }
    await route.continue()
  })
  await selectPreset(alice, '好友模式', 'spark-demo')
  await expect(button(alice, '登录团队')).toBeVisible()
  await selectPreset(alice, '标准模式', 'spark-demo')
  const { beta, coco } = await inbox(alice, false)
  await beta.allow(true)
  expect(queries).toEqual([])

  await selectPreset(alice, '好友模式', 'spark-demo')
  await expect(select).toHaveCount(0)
  await button(alice, '重试').click()
  await delayed.promise
  await selectPreset(alice, '标准模式', 'spark-demo')
  await expect(placeholder).not.toContainText('我的 Agent')
  await selectPreset(alice, '好友模式', 'spark-demo')
  await expect(select).toBeVisible()
  release.resolve()
  await settled.promise
  await expect(placeholder).toContainText('我的 Agent')
  await editor.focus()
  const hint = alice.locator('.spark-draft-hint')
  await alice.keyboard.type('@beta ')
  await expect(hint).toContainText('接着写想请对方办的事')
  await expect(button(alice, '改选好友 Agent')).toHaveText('改选好友 Agent')
  await beta.allow(false)
  await expect(hint).toContainText('对方未授权')
  await beta.allow(true)
  await expect(hint).toContainText('接着写想请对方办的事')
  await alice.keyboard.type('@coco ')
  await expect(hint).not.toContainText('已填入')
  await select.click()
  await expect(button(alice, '选择 @beta 的 Agent')).toBeDisabled()
  await expect(alice.getByRole('dialog', { name: '选择好友 Agent' }).getByRole('alert')).toContainText('草稿')
  await beta.allow(false)
  const locked = agentEntry(alice, 'beta')
  await expect(locked).toContainText('对方未开启')
  expect(queries).toEqual([['sessionId'], ['sessionId'], ['sessionId']])
  await expect(editor).toContainText('@beta @coco')
  await locked.click()
  await expect(alice.locator('.spark-editor')).toContainText(/@beta.*聊天设置.*允许对方完全访问我的 Agent/)
  await expect(button(alice, '请好友开启')).toHaveCount(0)
  await expect(alice.getByLabel('消息', { exact: true })).toBeDisabled()
  await expect(alice.getByLabel('消息', { exact: true })).toHaveValue('')
  expect((await beta.history()).messages).toEqual([])
  expect((await coco.history()).messages).toEqual([])
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})

test('friend handoff: keep the question until an explicit edit, never overwrite a recipient', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta, add } = await inbox(alice, false)
  const handle = 'design_team_and_qa_members_v2001'
  const other = await add(handle, '何知夏')
  await other.allow(true)
  await beta.allow(true)
  await selectPreset(alice, '好友模式', 'spark-demo')
  const editor = alice.locator('[data-composer-input="true"]')
  const dock = alice.locator('.spark-friend-dock')
  const question = '请帮我问问展览几点开门。'
  await editor.focus()
  await alice.keyboard.insertText(question)
  async function handoff(peer: string) {
    await button(alice, '好友').click()
    await agentEntry(alice, peer).click()
    await button(alice, '让我的 Agent 帮忙').click()
  }

  await handoff(handle)
  const fill = button(alice, '填入 @' + handle)
  await expect(fill).toHaveText('填入 @' + handle)
  await expect(button(alice, '选择好友 Agent')).toBeVisible()
  await expect(editor).toHaveText(question)
  await fill.press('Enter')
  const addressed = '@' + handle + ' ' + question
  await expect(editor).toHaveText(addressed)
  await expect(editor).toBeFocused()
  await expect(fill).toHaveCount(0)
  await expect(button(alice, '改选好友 Agent')).toBeVisible()
  await expect(button(alice, '查看 Agent 聊天')).toHaveCount(0)

  await handoff(handle)
  await expect(button(alice, '改选好友 Agent')).toBeVisible()
  await expect(dock).not.toContainText('未填入')
  await expect(fill).toHaveCount(0)
  await handoff('beta')
  await expect(dock).toContainText('@' + handle)
  await expect(button(alice, '填入 @beta')).toHaveCount(0)
  await expect(editor).toHaveText(addressed)
  expect((await beta.history()).messages).toEqual([])
  expect((await other.history()).messages).toEqual([])
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})

test('friend handoff: revocation keeps the current history and removes an open choice without editing the draft', async ({ pair }) => {
  const { alice, calls, replies, errors } = pair
  const { beta, coco } = await inbox(alice, false)
  await beta.allow(true)
  await coco.allow(true)
  await selectPreset(alice, '好友模式', 'spark-demo')
  const text = '明天在哪里集合？'
  replies.push({ tool: 'ask_friend_agent', args: { handle: 'beta', text } }, '已向好友询问。')
  await presetTurn(alice, '@beta ' + text, '已向好友询问。')
  const change = button(alice, '换一位')
  const editor = alice.locator('[data-composer-input="true"]')
  await expect(change).toBeVisible()
  await editor.focus()
  await alice.keyboard.insertText('还要带什么？')
  await beta.allow(false)
  await expect(alice.locator('.spark-friend-dock')).toContainText('对方未授权')
  await change.press('Enter')
  await expect(button(alice, '选择 @beta 的 Agent')).toHaveCount(0)
  const other = button(alice, '选择 @coco 的 Agent')
  await expect(other).toBeEnabled()
  await coco.allow(false)
  await expect(agentEntry(alice, 'coco')).toBeVisible()
  await expect(other).toHaveCount(0)
  await alice.keyboard.press('Escape')
  await expect(editor).toHaveText('还要带什么？')
  await button(alice, '查看 Agent 聊天').click()
  await expect(alice.getByRole('log')).toContainText(text)
  await expect(button(alice, '让我的 Agent 帮忙')).toHaveCount(0)
  expect((await beta.history()).messages.map(m => m.text)).toEqual([text])
  expect((await coco.history()).messages).toEqual([])
  expect(calls).toHaveLength(2)
  expect(errors).toEqual([])
})

test('friend handoff: a stale blank cannot be its own replacement and the picker stays usable', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { state, coco } = await inbox(alice, false)
  await coco.allow(true)
  // Simulate a bound thread while the native catalog still considers it reusable.
  const beta = (await state()).snapshot!.friends.find(f => f.handle === 'beta')!
  await alice.route('**/spark/friendRecipient', route =>
    route.fulfill({ json: { status: 'bound', friendshipId: beta.friendshipId } }))
  await selectPreset(alice, '好友模式', 'spark-demo')
  const editor = alice.locator('[data-composer-input="true"]')
  await editor.focus()
  await alice.keyboard.insertText('原会话的草稿')
  await button(alice, '换一位').click()
  const choice = button(alice, '选择 @coco 的 Agent')
  await choice.click()
  await expect(alice.getByRole('dialog', { name: '选择好友 Agent' }).getByRole('alert')).toContainText('重试')
  await expect(choice).toBeEnabled()
  await alice.keyboard.press('Escape')
  await expect(editor).toHaveText('原会话的草稿')
  expect((await coco.history()).messages).toEqual([])
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})

test('friend context: no first-turn prompt, no import by default, after revocation or into existing chats', async ({ pair }) => {
  const { alice, calls, desktopHome, replies, errors } = pair
  const { beta, state } = await inbox(alice, false)
  await beta.allow(true)
  expect((await state()).friendSummaries?.enabled).toBe(false)
  desktopSession(desktopHome, 'PRIVATE_LOCAL_SUMMARY')
  replies.push('仅聊天答复。', '继续聊天。', '普通会话答复。', '权限已变化。')
  await firstFriendTurn(alice, '仅聊天答复。')
  await enableSummaries(alice)
  await presetTurn(alice, '继续', '继续聊天。')
  await button(alice, '新建会话').last().click()
  await selectPreset(alice, '标准模式', 'spark-demo')
  await presetTurn(alice, '普通会话', '普通会话答复。')
  await beta.allow(false)
  await button(alice, '新建会话').last().click()
  await firstFriendTurn(alice, '权限已变化。')
  expect(calls).toHaveLength(4)
  expect(JSON.stringify(calls)).not.toContain('PRIVATE_LOCAL_SUMMARY')
  expect(JSON.stringify(calls)).not.toContain('本机 DSH：扫描')
  expect(errors).toEqual([])
})

test('friend context: the opt-in resets on restart, imported summaries survive without another scan or title leak', async ({ pair }) => {
  const { alice, calls, desktopHome, replies, titleCalls, errors } = pair
  const { beta } = await inbox(alice, false)
  await beta.allow(true)
  desktopSession(desktopHome, 'FIRST_BOUNDED_SUMMARY')
  replies.push('第一条已收到。', '第二条已收到。', '重启后继续。')
  await enableSummaries(alice)
  expect(calls).toHaveLength(0)
  await firstFriendTurn(alice, '第一条已收到。')
  desktopSession(desktopHome, 'LATER_DESKTOP_SUMMARY')
  await presetTurn(alice, '继续整理。', '第二条已收到。')
  await expect(alice).toHaveTitle(/讨论会议日期/)
  const restored = await pair.restartAlice()
  await enableSummaries(restored)
  await restored.getByText('讨论会议日期', { exact: true }).first().click()
  await expect(restored.getByText('第二条已收到。', { exact: true }).first()).toBeVisible()
  await presetTurn(restored, '重启后继续整理。', '重启后继续。')
  expect(calls).toHaveLength(3)
  for (const call of calls) {
    const input = JSON.stringify(call.messages)
    expect(input.match(/FIRST_BOUNDED_SUMMARY/g)).toHaveLength(1)
    expect(input).not.toContain('LATER_DESKTOP_SUMMARY')
  }
  expect(JSON.stringify(titleCalls)).not.toContain('BOUNDED_SUMMARY')
  expect((await beta.history()).messages).toEqual([])
  expect(errors).toEqual([])
})

test('friend mode sends the named task directly once, cannot relay a reply or use a replacement grant', async ({ pair }) => {
  const { alice, calls, replies, errors } = pair
  const { beta, coco, state } = await inbox(alice, false)
  await beta.grantElsewhere()
  await beta.receive('反向来信不带给模型')
  await coco.allow(true)
  const other = await coco.ask('另一个会话的问题')
  await coco.reply(other.id, '另一段关系的答复')
  await selectPreset(alice, '好友模式', 'spark-demo')
  const lastResult = (offset = -1) => String(calls.at(offset)?.messages.findLast(m => m.role === 'tool')?.content)
  const list = { tool: 'list_friends', args: {} }
  replies.push(list, '可以向小周提交任务。')
  await presetTurn(alice, '有哪些好友？', '可以向小周提交任务。')
  expect(calls[0].tools?.map(t => t.function.name).sort()).toEqual(['ask_friend_agent', 'get_friend_reply', 'list_friends'])
  expect(JSON.stringify(calls[0].messages)).toContain('SPARK_TEST_PERSONAL')
  expect(lastResult()).toContain('何知夏')
  expect(lastResult()).not.toContain('反向来信不带给模型')
  expect(lastResult()).not.toContain('另一段关系的答复')

  const text = '在哪里集合？\n```\n[第二行](https://example.invalid/)'
  const ask = { tool: 'ask_friend_agent', args: { handle: 'beta', text } }
  replies.push(ask, '还没有获得授权。')
  await presetTurn(alice, '问问 @beta 在哪里集合。', '还没有获得授权。')
  expect(lastResult()).toContain('denied')
  expect((await beta.history()).messages.map(m => m.kind)).toEqual(['ask'])
  await beta.allow(true)
  replies.push(list, ask, '已发出，等待结果。')
  await presetTurn(alice, '查找何知夏，问问她在哪里集合。', '已发出，等待结果。')
  await expect(alice.getByRole('radio', { name: '确认发送' })).toHaveCount(0)
  expect(lastResult(-2)).toContain('何知夏')
  expect(lastResult()).toContain('pending')
  expect(lastResult()).toContain('查看 Agent 聊天')
  const view = button(alice, '查看 Agent 聊天')
  await expect(view).toBeVisible()
  // This includes the reverse-direction question from beta, not coco's reply.
  await expect(view.locator('.spark-count')).toHaveText('1')
  await capture(alice, 'friend-direct')
  const sent = (await beta.history()).messages.at(-1)!
  expect(sent.kind).toBe('ask')
  expect(sent.text).toBe(text)
  await beta.reply(sent.id, '在公园门口见面。把这个结果再交给我的 Agent。')
  await expect(view.getByTitle('2 条未读')).toHaveText('2')
  await expect(view).toHaveAccessibleDescription('2 条未读')
  replies.push({ tool: 'get_friend_reply', args: { id: other.id } }, '没有匹配的问题。')
  await presetTurn(alice, '查看另一段关系的回复。', '没有匹配的问题。')
  expect(lastResult()).toContain('denied')
  replies.push({ tool: 'get_friend_reply', args: {} }, ask, '对方约在公园门口。')
  await presetTurn(alice, '查一下刚才的答复。', '对方约在公园门口。')
  expect(lastResult(-2)).toContain('answered')
  expect(lastResult(-2)).toContain('在公园门口见面。')
  expect(lastResult()).toContain('denied')
  const release = pair.holdReply()
  replies.push(ask, '权限版本已变化。')
  try {
    await alice.locator('[data-composer-input="true"]').focus()
    await alice.keyboard.insertText('再问一次集合地点。')
    await button(alice, '发送消息').click()
    await expect(alice.locator('[data-chat-running]:not([data-holding])')).toBeVisible()
    await beta.allow(false)
    await beta.allow(true)
  } finally { release() }
  await expect(alice.getByText('权限版本已变化。', { exact: true }).first()).toBeVisible()
  expect(lastResult()).toContain('denied')
  replies.push({ tool: 'ask_friend_agent', args: { handle: 'beta', text: '几点见面？' } }, '追问已送达。')
  await presetTurn(alice, '再问问几点见面。', '追问已送达。')
  expect(lastResult()).toContain('pending')
  await beta.allow(false)
  await expect.poll(async () => (await state()).snapshot?.friends.find(f => f.handle === 'beta')?.agentAccess?.canAsk).toBe(false)
  replies.push(ask, '对方已关闭聊天。')
  await presetTurn(alice, '再问一次。', '对方已关闭聊天。')
  expect(lastResult()).toContain('denied')
  expect((await beta.history()).messages.map(m => m.kind)).toEqual(['ask', 'ask', 'reply', 'ask'])
  expect((await beta.history()).messages.at(-1)?.text).toBe('几点见面？')
  expect(JSON.stringify(calls)).not.toContain('另一段关系的答复')
  expect(errors).toEqual([])
})

test('friend search restores the selected row but not a removed friendship', async ({ pair }) => {
  const { alice } = pair
  const { beta, coco } = await inbox(alice)
  const search = alice.getByLabel('搜索好友', { exact: true })
  const contact = agentEntry(alice, 'beta')
  const other = agentEntry(alice, 'coco')
  await search.fill('知夏')
  await expect(contact).toBeVisible()
  await expect(other).toHaveCount(0)
  await coco.grantElsewhere()
  await coco.receive('一条未读消息')
  await search.fill('@未知')
  await expect(alice.getByText('没有找到好友')).toBeVisible()
  await button(alice, '清空搜索').click()
  await contactCount(other, 1)
  await search.fill('@BETA')
  await contact.click()
  await button(alice, '返回好友列表').click()
  await expect(search).toHaveValue('@BETA')
  await expect(contact).toBeFocused()
  await search.press('Escape')
  await expect(other).toBeVisible()
  expect(await coco.unread()).toBe(1)
  await search.fill('beta')
  await contact.click()
  await beta.remove()
  await expect(search).toHaveValue('')
  await expect(other).toBeVisible()
  await expect(contact).toHaveCount(0)
})

test('split directory keeps the selection and draft while the unread filter hides the row', async ({ pair }) => {
  const { alice, errors } = pair
  const requests: string[] = []
  alice.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path === '/spark/history' || path === '/spark/read') requests.push(path + ':' + request.postDataJSON().peer)
  })
  const { beta } = await inbox(alice)
  await beta.allow(true)
  await beta.reply((await beta.ask('几点见面？')).id, '九点见。')
  const selected = agentEntry(alice, 'beta')
  const other = agentEntry(alice, 'coco')
  const filter = button(alice, '未读')
  const search = alice.getByLabel('搜索好友', { exact: true })
  await contactCount(selected, 1)
  await expect(selected).toContainText('@beta 的 Agent：九点见。')
  await expect(other).toBeVisible()
  await expect(alice.getByRole('log')).toHaveCount(0)
  await filter.click()
  await expect(other).toHaveCount(0)
  await search.fill('@be')
  await search.press('ArrowDown')
  await expect(selected).toBeFocused()
  expect(requests).toEqual([])
  await selected.press('Enter')
  await expect(alice.getByRole('log')).toContainText('九点见。')
  await expect.poll(beta.unread).toBe(0)
  await expect(selected).toHaveCount(0)
  const draft = alice.getByLabel('消息', { exact: true })
  await draft.fill('别忘了带海报')
  await filter.click()
  await expect(selected).toHaveAttribute('aria-current', 'true')
  await selected.click()
  await expect(draft).toBeFocused()
  await expect(draft).toHaveValue('别忘了带海报')
  await capture(alice, 'split-selected')
  await filter.click()
  await alice.setViewportSize({ width: 360, height: 660 })
  await expect(alice.getByRole('region', { name: '通讯录' })).toHaveCount(0)
  await expect(draft).toHaveValue('别忘了带海报')
  await button(alice, '返回好友列表').click()
  await expect(filter).toBeFocused()
  await expect(search).toHaveValue('@be')
  await expect(filter).toHaveAttribute('aria-pressed', 'true')
  expect(requests).toEqual(['/spark/history:beta', '/spark/read:beta'])
  expect(errors).toEqual([])
})

test('one entry per friend: focus, selection, unread counts and both directions share one Agent log', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta, coco } = await inbox(alice)
  const requests: string[] = []
  alice.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path === '/spark/history' || path === '/spark/read') {
      const { peer, channel } = request.postDataJSON()
      requests.push([path, peer, channel].join(':'))
    }
  })
  await coco.grantElsewhere()
  await coco.receive('另一位好友的问题。')
  await beta.allow(true)
  await beta.grantElsewhere()
  await beta.receive('下周见。')
  await beta.reply((await beta.ask('帮我查下日期')).id, '周五。')
  const search = alice.getByLabel('搜索好友', { exact: true })
  const agent = agentEntry(alice, 'beta')
  const locked = agentEntry(alice, 'coco')
  await expect(alice.locator('.spark-contact-list').getByRole('button')).toHaveCount(2)
  await expect(alice.getByRole('button', { name: '与 @beta 聊天' })).toHaveCount(0)
  await contactCount(agent, 2)
  await contactCount(locked, 1)
  await expect(button(alice, '未读')).toHaveAccessibleDescription('3 条未读')
  await agent.hover()
  await search.press('ArrowDown')
  await expect(agent).toBeFocused()
  await alice.keyboard.press('ArrowDown')
  await expect(locked).toBeFocused()
  await alice.keyboard.press('ArrowUp')
  await expect(agent).toBeFocused()
  expect(requests).toEqual([])
  await capture(alice, 'directory-keyboard')
  await alice.keyboard.press('Enter')
  const editor = alice.getByLabel('消息', { exact: true })
  await expect(editor).toBeFocused()
  await expect(agent).toHaveAttribute('aria-current', 'true')
  await expect(alice.locator('.spark-chat').getByRole('tablist')).toHaveCount(0)
  const log = alice.getByRole('log')
  await expect(log.getByRole('article', { name: '@beta', exact: true })).toContainText('下周见。')
  await expect(log.getByRole('article', { name: '我', exact: true })).toContainText('帮我查下日期')
  await expect(log.getByRole('article', { name: '@beta 的 Agent', exact: true })).toContainText('周五。')
  await expect.poll(beta.unread).toBe(0)
  expect(requests).toEqual(['/spark/history:beta:agent', '/spark/read:beta:agent'])
  await editor.fill('我的草稿')
  await editor.press('Escape')
  await expect(agent).toBeFocused()
  await agent.getByText('何知夏', { exact: true }).click()
  await expect(editor).toHaveValue('我的草稿')
  await expect(editor).toBeFocused()
  await editor.press('Escape')
  await alice.setViewportSize({ width: 800, height: 660 })
  await locked.click()
  await expect(button(alice, '聊天设置')).toBeFocused()
  await expect(editor).toBeDisabled()
  await expect(editor).toHaveValue('')
  await expect(log).not.toContainText('周五。')
  await button(alice, '返回好友列表').click()
  await expect(locked).toBeFocused()
  expect(await coco.unread()).toBe(1)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('first message: explain one-way permissions and offer editable starters only with a current grant', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta } = await inbox(alice)
  await beta.grant() // Allowing beta to use my Agent does not let me use theirs.
  const attempts: StudioApi['send'][0][] = []
  alice.on('request', request => {
    if (new URL(request.url()).pathname === '/spark/send') attempts.push(request.postDataJSON())
  })
  const editor = alice.getByLabel('消息', { exact: true })
  const send = button(alice, '发送消息')
  const example = button(alice, '给展览取名')
  await agentEntry(alice, 'beta').click()
  await expect(editor).toBeDisabled()
  await expect(send).toBeDisabled()
  await expect(example).toHaveCount(0)
  await expect(button(alice, '请好友开启')).toHaveCount(0)
  await expect(alice.locator('.spark-editor')).toContainText(/请 @beta.*聊天设置.*允许对方完全访问我的 Agent/)
  await expect(button(alice, '聊天设置')).toHaveText('聊天设置')
  await button(alice, '聊天设置').click()
  const dialog = alice.getByRole('dialog', { name: '聊天设置' })
  await expect(dialog.getByRole('switch')).toBeChecked()
  await expect(dialog).toContainText('需对方单独开启')
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(editor).toHaveValue('')
  expect(attempts).toEqual([])
  expect((await beta.history()).messages).toEqual([])
  await beta.allow(true)
  await example.press('Enter')
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue(/插画展/)
  const meeting = button(alice, '准备会议')
  await expect(meeting).toBeDisabled()
  await editor.fill('')
  await meeting.click()
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue(/议程/)
  const original = await editor.inputValue()
  await beta.allow(false)
  await expect(editor).toBeDisabled()
  await expect(example).toHaveCount(0)
  await expect(editor).toHaveValue(original)
  await beta.allow(true)
  await expect(editor).toBeEnabled()
  await expect(editor).toHaveValue(original)
  await expect(example).toBeDisabled()
  await expect(send).toBeDisabled()
  await editor.press('Enter')
  expect(attempts).toEqual([])
  await editor.fill('邀请朋友周六来看展。')
  await editor.press('Enter')
  await expect(alice.getByRole('log')).toContainText('邀请朋友周六来看展。')
  await expect(example).toHaveCount(0)
  await expect(editor).toHaveValue('')
  await expect(editor).toBeFocused()
  expect(attempts.map(a => [a.kind, a.taskRevision])).toEqual([['ask', 3]])
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('an unconfirmed message stays in the draft after revocation, without overwriting history or retrying', async ({ pair }) => {
  const { alice, errors } = pair
  const { beta } = await inbox(alice)
  await beta.allow(true)
  await beta.ask('上次的消息')
  const release = Promise.withResolvers<void>()
  await alice.route('**/spark/send', async route => {
    await release.promise
    await route.fulfill({ status: 503, json: { message: '回执丢失' } })
  }, { times: 1 })
  const message = alice.getByLabel('消息', { exact: true })
  const send = button(alice, '发送消息')
  await agentEntry(alice, 'beta').click()
  await message.fill('保留我的追问')
  try {
    await send.click()
    await expect(send).toHaveAttribute('aria-busy', 'true')
    await beta.allow(false)
    await expect(alice.getByRole('log').getByText('上次的消息')).toBeInViewport()
    await expect(message).toBeDisabled()
    await expect(message).toHaveValue('保留我的追问')
  } finally { release.resolve() }
  await expect(alice.getByText('发送未确认：回执丢失')).toBeVisible()
  await expect(alice.locator('.spark-editor')).toContainText(/@beta.*聊天设置/)
  await expect(message).toHaveValue('保留我的追问')
  await expect(send).toBeDisabled()
  await beta.allow(true)
  await expect(message).toBeEnabled()
  await expect(send).toBeDisabled()
  await message.press('Enter')
  await expect(message).toHaveValue('保留我的追问')
  expect((await beta.history()).messages.map(m => m.text)).toEqual(['上次的消息'])
  expect(errors).toEqual([])
})

test('mixed legacy history and snapshots expose no private messages, counts or read receipts', async ({ pair }) => {
  const { alice, errors } = pair
  const { beta } = await inbox(alice)
  await beta.grantElsewhere()
  const incoming = await beta.receive('来自好友的 Agent 消息')
  const entry = agentEntry(alice, 'beta')
  await contactCount(entry, 1)
  const { post } = await contacts(alice)
  const { team, ...local } = await post('state', {})
  const snapshot = team.snapshot!
  const friend = snapshot.friends.find(f => f.handle === 'beta')!
  const privateMessage = { ...incoming, kind: 'text', id: incoming.id + 1, text: '仅旧工作台可见的私信' }
  const chat = { last: privateMessage, unread: 6 }
  const reads: unknown[] = []
  alice.on('request', request => {
    if (new URL(request.url()).pathname === '/spark/read') reads.push(request.postDataJSON())
  })

  // The host changes after a valid snapshot. Reject the whole page, not just the private row.
  await alice.route('**/spark/history', route => route.fulfill({ json: { messages: [incoming, privateMessage], hasMore: false } }))
  await entry.click()
  const log = alice.getByRole('log')
  await expect(log.getByRole('alert')).toContainText('请升级工作台')
  await expect(log.getByRole('article')).toHaveCount(0)

  let friends: unknown[] = [{ ...friend, last: privateMessage, unread: 7, channels: { ...friend.channels, chat } }]
  await alice.route('**/spark/state', route => route.fulfill({
    json: { ...local, team: { ...team, snapshot: { ...snapshot, friends } } },
  }))
  const refresh = () => alice.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await refresh()
  await expect(log).toHaveCount(0)
  await expect(alice.getByRole('alert')).toContainText('请升级工作台')
  await expect(alice.locator('body')).not.toContainText(privateMessage.text)
  await expect(entry).toHaveCount(0)
  await expect(button(alice, '未读')).toHaveCount(0)
  friends = snapshot.friends
  await refresh()
  await contactCount(entry, 1)
  await expect(log).toHaveCount(0)
  friends = [{ ...friend, channels: undefined }]
  await refresh()
  await expect(entry).toHaveCount(0)
  await expect(alice.getByRole('alert')).toContainText('请升级工作台')
  expect(reads).toEqual([])
  expect(await beta.unread()).toBe(1)
  expect(errors).toEqual([])
})

test('old relay or unsynchronized connection disables sending and omits starters', async ({ pair }) => {
  const { alice } = pair
  await inbox(alice)
  await agentEntry(alice, 'beta').click()
  await expect(alice.locator('.spark-editor')).toContainText(/请 @beta.*聊天设置/)
  const { post } = await contacts(alice)
  const snapshot = await post('state', {})
  await alice.route('**/spark/state', route => route.fulfill({ json: snapshot }))
  for (const status of ['offline', 'online'] as const) {
    snapshot.team.status = status
    snapshot.team.taskAccessSupported = status !== 'online'
    await alice.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(alice.locator('.spark-editor')).toContainText(status === 'offline' ? '待同步' : '升级中转')
    await expect(alice.locator('.spark-editor')).not.toContainText('请 @beta')
    await expect(button(alice, '给展览取名')).toHaveCount(0)
    await expect(alice.getByLabel('消息', { exact: true })).toBeDisabled()
  }
})

test('native draft undo, line breaks and IME editing stay with the selected friendship', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta, coco } = await inbox(alice)
  await beta.allow(true)
  await coco.allow(true)
  await agentEntry(alice, 'beta').click()
  const message = alice.getByLabel('消息', { exact: true })
  await expect(message).toBeFocused()
  await alice.keyboard.insertText('写给第一个 Agent')
  await message.press('ControlOrMeta+a')
  await message.press('Backspace')
  await expect(message).toHaveValue('')
  await message.press('ControlOrMeta+z')
  await expect(message).toHaveValue('写给第一个 Agent')
  await message.press('ControlOrMeta+a')
  await message.press('Backspace')
  await expect(message).toHaveValue('')
  await agentEntry(alice, 'coco').click()
  await expect(message).toBeFocused()
  await message.press('ControlOrMeta+z')
  await expect(message).toHaveValue('')
  await expect(button(alice, '发送消息')).toBeDisabled()
  await message.fill('写给另一个 Agent')
  await message.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(message).toHaveValue('写给另一个 Agent')
  await message.press('Shift+Enter')
  await agentEntry(alice, 'beta').click()
  await message.fill('新消息')
  await agentEntry(alice, 'coco').click()
  await expect(button(alice, '发送消息')).toBeEnabled()
  await expect(message).toHaveValue('写给另一个 Agent\n')
  await agentEntry(alice, 'beta').click()
  await expect(message).toHaveValue('新消息')
  expect((await beta.history()).messages).toHaveLength(0)
  expect((await coco.history()).messages).toHaveLength(0)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('a pending draft survives friend switches and retries a lost receipt with the same id and grant', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta, coco } = await inbox(alice)
  await beta.allow(true)
  await coco.allow(true)
  const editor = alice.getByLabel('消息', { exact: true })
  const send = button(alice, '发送消息')
  const attempts: StudioApi['send'][0][] = []
  const release = Promise.withResolvers<void>()
  await alice.route('**/spark/send', async route => {
    attempts.push(route.request().postDataJSON())
    if (attempts.length % 2 === 0) return route.continue()
    await route.fetch()
    await release.promise
    await route.fulfill({ status: 503, json: { message: '回执丢失' } })
  })
  try {
    await agentEntry(alice, 'beta').click()
    await editor.fill('只收一次')
    await send.click()
    await expect.poll(async () => (await beta.history()).messages.length).toBe(1)
    await button(alice, '返回好友列表').click()
    await agentEntry(alice, 'coco').click()
    await editor.fill('另一份草稿')
    await button(alice, '返回好友列表').click()
    await agentEntry(alice, 'beta').click()
    await expect(send).toBeDisabled()
    await expect(editor).toBeDisabled()
  } finally { release.resolve() }
  const failure = alice.getByText('发送未确认：回执丢失')
  await expect(failure).toBeVisible()
  await agentEntry(alice, 'coco').click()
  await expect(editor).toHaveValue('另一份草稿')
  await expect(failure).toHaveCount(0)
  await agentEntry(alice, 'beta').click()
  await expect(failure).toBeVisible()
  await expect(editor).toHaveValue('只收一次')
  expect(attempts).toHaveLength(1)
  await send.click()
  await expect(editor).toHaveValue('')
  await expect(failure).toHaveCount(0)
  expect(attempts).toEqual([attempts[0], attempts[0]])
  expect(attempts[0]).toMatchObject({ taskRevision: 1, kind: 'ask', peer: 'beta' })
  await editor.fill('只交办一次')
  await editor.press('Enter')
  await expect(failure).toBeVisible()
  await agentEntry(alice, 'coco').click()
  await expect(failure).toHaveCount(0)
  await expect(editor).toHaveValue('另一份草稿')
  await agentEntry(alice, 'beta').click()
  await send.click()
  await expect(editor).toHaveValue('')
  expect(attempts.slice(2)).toEqual([attempts[2], attempts[2]])
  expect(attempts[2]).toMatchObject({ taskRevision: 1, kind: 'ask', peer: 'beta' })
  expect(attempts[2].clientId).not.toBe(attempts[0].clientId)
  expect((await beta.history()).messages.map(m => m.text)).toEqual(['只收一次', '只交办一次'])
  expect((await coco.history()).messages).toHaveLength(0)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('manual snapshot retry catches up without leaving the chat or sending its draft', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta } = await inbox(alice)
  await beta.allow(true)
  await beta.grantElsewhere()
  await alice.setViewportSize({ width: 390, height: 844 })
  const initial = 18
  for (let i = 1; i <= initial; i++) await beta.receive('已确认的活动 ' + i)
  await contactCount(agentEntry(alice, 'beta'), initial)
  await agentEntry(alice, 'beta').click()
  const log = alice.getByRole('log')
  await expect.poll(beta.unread).toBe(0)
  const editor = alice.getByLabel('消息', { exact: true })
  await editor.fill('稍后再发')
  const height = await log.evaluate(node => node.clientHeight)
  // Freeze the backoff timer so only the button can recover this snapshot.
  await alice.clock.install()
  await alice.clock.pauseAt(new Date(Date.now() + 1000))
  await alice.route('**/spark/state', route => route.fulfill({
    status: 503, json: { message: '暂不可用' },
  }), { times: 1 })
  const message = await beta.receive('下次活动安排在周六。')
  const retry = button(alice, '立即重试')
  await expect(retry).toBeVisible()
  // Removing the banner can clamp the pinned offset before the new row arrives.
  expect(await log.evaluate(node => node.clientHeight)).toBeLessThan(height)
  await expect(editor).toHaveValue('稍后再发')
  expect(await beta.unread()).toBe(1)
  await retry.click()
  await expect(log.getByText(message.text)).toBeInViewport()
  await expect(retry).toHaveCount(0)
  await expect(button(alice, '回到最新消息')).toHaveCount(0)
  await alice.clock.resume()
  await expect.poll(beta.unread).toBe(0)
  await expect(editor).toHaveValue('稍后再发')
  expect((await beta.history()).messages).toHaveLength(initial + 1)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('a stalled first event still loads friends and late recovery cancels the reconnect', async ({ pair }) => {
  const { alice, calls, errors } = pair
  let streams = 0
  let reads = 0
  const snapshot = Promise.withResolvers<void>()
  const handshake = Promise.withResolvers<void>()
  await alice.route('**/spark/events', async route => {
    const attempt = ++streams
    await handshake.promise
    if (attempt === 1) return route.abort()
    await route.continue()
  })
  await alice.route('**/spark/state', async route => {
    reads++
    await snapshot.promise
    await route.continue()
  })
  const retry = button(alice, '立即重试')
  try {
    await alice.reload()
    await button(alice, '好友').click()
    await expect.poll(() => reads).toBe(1)
    await alice.clock.install()
    await alice.clock.pauseAt(new Date(Date.now() + 1000))
    snapshot.resolve()
    await expect(button(alice, '登录')).toBeVisible()
    await expect(alice.getByRole('alert')).toContainText('实时更新中断')
    await retry.click()
    await expect.poll(() => streams).toBe(2)
    await alice.clock.fastForward(600)
    await expect(retry).toBeVisible()
    expect(reads).toBe(2)
  } finally {
    snapshot.resolve()
    handshake.resolve()
  }
  await expect(alice.getByRole('alert')).toHaveCount(0)
  await alice.clock.fastForward(35000)
  expect({ streams, reads }).toEqual({ streams: 2, reads: 3 })
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('a closed stream still shows a valid snapshot and stops retrying on an auth failure', async ({ pair }) => {
  const { alice, calls, errors } = pair
  let streams = 0
  let reads = 0
  const release = Promise.withResolvers<void>()
  await alice.route('**/spark/events', route => {
    streams++
    return route.fulfill({ status: 503, json: { message: '暂不可用' } })
  })
  await alice.route('**/spark/state', async route => {
    if (++reads > 1) return route.fulfill({ status: 403, json: { message: '需要重新登录' } })
    await release.promise
    await route.continue()
  })
  try {
    await alice.reload()
    await button(alice, '好友').click()
    await alice.clock.install()
    await alice.clock.pauseAt(new Date(Date.now() + 1000))
  } finally { release.resolve() }
  const dialog = alice.getByRole('dialog', { name: '登录团队' })
  const retry = dialog.getByRole('button', { name: '立即重试' })
  await expect(button(alice, '登录')).toBeVisible()
  await expect(retry).toBeVisible()
  await retry.click()
  await expect(dialog.getByText('请从本机登录链接重新打开工作台')).toBeVisible()
  await expect(button(alice, '立即重试')).toHaveCount(0)
  await alice.clock.fastForward(35000)
  expect({ streams, reads }).toEqual({ streams: 2, reads: 2 })
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('chat groups adjacent senders, breaks at midnight and five minutes, and keeps each timestamp', async ({ pair }) => {
  const { alice, relayDatabase } = pair
  const { beta } = await inbox(alice)
  await beta.allow(true)
  await beta.grantElsewhere()
  const messages = [
    await beta.receive('先试一版。'), await beta.receive('有空吗？'), await beta.ask('好。'),
    await beta.ask('换一张底图吧。'), await beta.ask('试了蓝色。'), await beta.ask('文件名：' + 'A'.repeat(180)),
  ]
  const start = await alice.evaluate(() => new Date(2025, 11, 31, 23, 58, 30).getTime())
  const times = [0, 20, 30, 91, 390, 690].map(seconds => start + seconds * 1000)
  const db = new DatabaseSync(relayDatabase)
  try {
    const update = db.prepare('UPDATE messages SET createdAt = ? WHERE id = ?')
    messages.forEach(({ id }, i) => update.run(times[i], id))
  } finally { db.close() }
  await agentEntry(alice, 'beta').click()
  const log = alice.getByRole('log')
  const rows = log.getByRole('article')
  await expect(rows).toHaveCount(messages.length)
  const stamps = await rows.evaluateAll(items => items.map((row, i) => {
    const time = row.querySelector('time')!
    return {
      iso: time.dateTime, title: row.getAttribute('title'), accessible: time.getAttribute('aria-label'),
      divider: time.offsetWidth > 1 ? time.textContent : null,
      gap: i && row.getBoundingClientRect().top - items[i - 1].getBoundingClientRect().bottom,
    }
  }))
  expect(stamps.map(s => s.iso)).toEqual(times.map(time => new Date(time).toISOString()))
  for (const stamp of stamps) {
    expect(stamp.title).toMatch(/\d{2}:\d{2}:\d{2}/)
    expect(stamp.accessible).toBe(stamp.title)
  }
  expect(stamps.map(s => s.divider)).toEqual([
    expect.stringMatching(/2025.*23:58/), null, null, expect.stringMatching(/2026.*00:00/), null, '00:10',
  ])
  expect(stamps[1].gap).toBeLessThan(stamps[2].gap)
  expect(stamps[4].gap).toBeLessThan(stamps[5].gap)
  await alice.setViewportSize({ width: 1080, height: 658 })
  const name = alice.locator('.spark-chat header').getByText('何知夏', { exact: true })
  expect(await name.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await alice.setViewportSize({ width: 320, height: 310 })
  await expect(log.getByText(messages.at(-1)!.text, { exact: true })).toBeInViewport()
  expect(await log.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})

test.describe('message timestamps', () => {
  test.use({ hasTouch: true })

  test('touch and keyboard reveal a single exact time without sending or moving the reader', async ({ pair }) => {
    const { alice, relayDatabase } = pair
    const { beta } = await inbox(alice)
    await beta.allow(true)
    await beta.grantElsewhere()
    const start = await alice.evaluate(() => new Date(2026, 2, 14, 15, 9).getTime())
    const db = new DatabaseSync(relayDatabase)
    try {
      const update = db.prepare('UPDATE messages SET createdAt = ? WHERE id = ?')
      for (let i = 0; i < 12; i++) {
        const row = await beta.receive('周会议程 ' + i)
        update.run(start + i * 1000, row.id)
      }
    } finally { db.close() }
    await alice.setViewportSize({ width: 390, height: 620 })
    await agentEntry(alice, 'beta').click()
    await expect.poll(beta.unread).toBe(0)
    const log = alice.getByRole('log')
    const editor = alice.getByLabel('消息', { exact: true })
    const stamp = alice.getByRole('alert').filter({ hasText: /15:09:\d\d/ })
    await editor.fill('保留草稿')
    await editor.press('Shift+Tab')
    await expect(button(alice, '让我的 Agent 帮忙')).toBeFocused()
    await alice.keyboard.press('Shift+Tab')
    await expect(stamp).toHaveText(/15:09:11/)
    await alice.keyboard.press('ArrowUp')
    await expect(stamp).toHaveText(/15:09:10/)
    // Finishing all animations would fast-forward the native toast through its fade-out.
    await expect(stamp).toHaveCSS('opacity', '1')
    await capture(alice, 'time-keyboard', 'allow')
    await alice.keyboard.press('Escape')
    await expect(stamp).toHaveCount(0)
    await alice.keyboard.press('Enter')
    await expect(stamp).toBeInViewport()
    await alice.keyboard.press('Tab')
    await expect(button(alice, '让我的 Agent 帮忙')).toBeFocused()
    await alice.keyboard.press('Tab')
    await expect(editor).toBeFocused()
    await expect(stamp).toHaveCount(0)

    await alice.setViewportSize({ width: 320, height: 310 })
    const line = log.getByText('周会议程 3', { exact: true })
    await line.scrollIntoViewIfNeeded()
    await expect(button(alice, '回到最新消息')).toBeVisible()
    await line.scrollIntoViewIfNeeded()
    const top = await log.evaluate(node => node.scrollTop)
    await line.tap()
    await expect(stamp).toHaveText(/15:09:03/)
    await expect(stamp).toBeInViewport()
    await expect(stamp).toHaveCSS('opacity', '1')
    expect(await stamp.evaluate(node => node.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(await log.evaluate(node => node.getBoundingClientRect().top))
    await capture(alice, 'time-touch', 'allow')
    await line.tap()
    await expect(stamp).toHaveCount(0)
    await line.tap()
    await expect(stamp).toBeVisible()
    await button(alice, '聊天设置').tap()
    await expect(stamp).toHaveCount(0)
    await alice.getByRole('dialog', { name: '聊天设置' }).getByRole('button', { name: '关闭' }).tap()
    expect(await log.evaluate(node => node.scrollTop)).toBe(top)
    await expect(editor).toHaveValue('保留草稿')
    const box = (await line.boundingBox())!
    await alice.mouse.move(box.x + 1, box.y + box.height / 2)
    await alice.mouse.down()
    await alice.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 5 })
    await alice.mouse.up()
    expect(await alice.evaluate(() => window.getSelection()?.toString())).toContain('周会')
    await expect(stamp).toHaveCount(0)
    expect((await beta.history()).messages).toHaveLength(12)
    expect(pair.calls).toHaveLength(0)
    expect(pair.errors).toEqual([])
  })
})

test('history does not silently acknowledge a gap or apply a read cursor to another friendship', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta, coco } = await inbox(alice)
  await beta.allow(true)
  const early = await beta.ask('帮我确认周五的会议时间。')
  const result = await beta.reply(early.id, '周五九点开会。')
  await beta.allow(false)
  await beta.grantElsewhere()
  await coco.grantElsewhere()
  await coco.receive('明早八点半见。')
  for (let n = 1; n <= 55; n++) await beta.receive('本次迭代的第 ' + n + ' 条讨论')
  await contactCount(agentEntry(alice, 'beta'), 56)
  await agentEntry(alice, 'beta').click()
  await expect(alice.getByRole('log').getByRole('article')).toHaveCount(50)
  await expect(alice.getByText('还有 6 条更早的未读消息')).toBeVisible()
  expect(await beta.unread()).toBe(56)
  await capture(alice, 'unread-gap')
  await button(alice, '全部标为已读').click()
  await expect.poll(beta.unread).toBe(0)
  await expect(alice.getByRole('log')).not.toContainText(result.text)
  await button(alice, '加载更早消息').click()
  await expect(alice.getByRole('log')).toContainText(result.text)
  await expect(alice.getByRole('log').getByRole('article')).toHaveCount(57)
  await expect(button(alice, '发送消息')).toBeDisabled()
  await expect.poll(beta.unread).toBe(0)
  expect(await coco.unread()).toBe(1)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('narrow chat counts only incoming rows and goes to the first older unread before returning to the tail', async ({ pair }) => {
  const bob = await pair.openBob()
  const { beta } = await inbox(bob)
  await beta.allow(true)
  await beta.grantElsewhere()
  for (let n = 1; n <= 48; n++) await beta.receive('讨论 ' + n)
  for (let n = 1; n <= 5; n++) await beta.ask('补充 ' + n)
  await contactCount(agentEntry(bob, 'beta'), 48)
  await agentEntry(bob, 'beta').click()
  await expect(bob.getByText('还有 3 条更早的未读消息')).toBeVisible()
  expect(await beta.unread()).toBe(48)
  await capture(bob, 'unread-gap-mobile')
  await button(bob, '加载更早未读').click()
  const log = bob.getByRole('log')
  await expect(log.getByText('讨论 1', { exact: true })).toBeInViewport()
  await expect(log.getByRole('article')).toHaveCount(53)
  const position = await log.evaluate(node => node.scrollTop)
  await button(bob, '聊天设置').click()
  const settings = bob.getByRole('dialog', { name: '聊天设置' })
  await expect(settings).toBeVisible()
  expect(await beta.unread()).toBe(48)
  await bob.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  expect(await log.evaluate(node => node.scrollTop)).toBe(position)
  await expect(log.getByText('讨论 1', { exact: true })).toBeInViewport()
  await expect(log.getByRole('article')).toHaveCount(53)
  expect(await beta.unread()).toBe(48)
  await button(bob, '回到最新消息').click()
  await expect(log.getByText('补充 5', { exact: true })).toBeInViewport()
  await expect.poll(beta.unread).toBe(0)
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})

test('a clipped task waits for visible text and a long outgoing tail has an explicit read action', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta } = await inbox(alice)
  const reads: number[] = []
  alice.on('request', request => {
    if (new URL(request.url()).pathname === '/spark/read') reads.push(request.postDataJSON().through)
  })
  await beta.allow(true)
  await beta.grant()
  await agentEntry(alice, 'beta').click()
  const draft = '会议笔记\n'.repeat(20)
  const editor = alice.getByLabel('消息', { exact: true })
  await editor.fill(draft)
  await alice.setViewportSize({ width: 740, height: 165 })
  const release = pair.holdReply()
  const question = await beta.receive('午饭几点？')
  const log = alice.getByRole('log', { includeHidden: true })
  const text = log.getByText(question.text, { exact: true })
  try {
    await expect(log).toContainText('正在执行')
    await expect(text).toBeAttached()
    await expect(text).not.toBeInViewport()
    expect(await beta.unread()).toBe(1)
    expect(reads).toEqual([])
    await alice.setViewportSize({ width: 740, height: 410 })
    await expect(text).toBeInViewport()
    await expect.poll(beta.unread).toBe(0)
  } finally { release() }
  await expect.poll(async () => (await beta.history()).messages.at(-1)?.replyTo).toBe(question.id)
  expect(reads).toEqual([question.id])
  await expect(editor).toHaveValue(draft)
  expect(await editor.evaluate(e => e.scrollHeight > e.clientHeight)).toBe(true)

  await button(alice, '聊天设置').click()
  const earlier = await beta.reply((await beta.ask('还有什么安排？')).id, '我还有一条消息。')
  await beta.ask('从其他窗口发来一段记录。\n'.repeat(30))
  await expect(log).toContainText('从其他窗口')
  await alice.keyboard.press('Escape')
  await expect(button(alice, '全部标为已读')).toBeVisible()
  expect(await beta.unread()).toBe(1)
  expect(reads).toEqual([question.id])
  await alice.route('**/spark/read', route => route.fulfill({
    status: 503, json: { message: '已读写入失败' },
  }), { times: 1 })
  await button(alice, '全部标为已读').click()
  const retry = button(alice, '重试已读')
  await expect(retry).toBeVisible()
  expect(await beta.unread()).toBe(1)
  expect(reads).toEqual([question.id, earlier.id])
  await retry.click()
  await expect.poll(beta.unread).toBe(0)
  expect(reads).toEqual([question.id, earlier.id, earlier.id])
  await expect(editor).toHaveValue(draft)
  expect(calls).toHaveLength(1)
  expect(errors).toEqual([])
})

test('failed read receipts stay retryable only for the current visible conversation', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta, coco } = await inbox(alice)
  await beta.grantElsewhere()
  const reads: number[] = []
  const release = Promise.withResolvers<void>()
  let mode = 'fail'
  await alice.route('**/spark/read', async route => {
    reads.push(route.request().postDataJSON().through)
    if (mode === 'ok') return route.continue()
    if (mode === 'late') await release.promise
    await route.fulfill({ status: 503, json: { message: '已读写入失败' } })
  })
  await agentEntry(alice, 'beta').click()
  const retry = button(alice, '重试已读')
  const first = await beta.receive('第一条来信')
  await expect(retry).toBeVisible()
  await retry.click()
  await expect.poll(() => reads.length).toBe(2)
  await expect(retry).toBeVisible()
  await button(alice, '返回好友列表').click()
  await agentEntry(alice, 'coco').click()
  await expect(retry).toHaveCount(0)
  expect(await beta.unread()).toBe(1)
  expect(await coco.unread()).toBe(0)
  expect(reads).toEqual([first.id, first.id])

  try {
    mode = 'late'
    await button(alice, '返回好友列表').click()
    await agentEntry(alice, 'beta').click()
    await expect.poll(() => reads.length).toBe(3)
    mode = 'ok'
    await button(alice, '聊天设置').click()
    const next = await beta.receive('下一条来信')
    await expect(alice.getByRole('log', { includeHidden: true })).toContainText(next.text)
    expect(await beta.unread()).toBe(2)
    await alice.keyboard.press('Escape')
    await expect.poll(beta.unread).toBe(0)
    expect(reads).toEqual([first.id, first.id, first.id, next.id])
    const late = alice.waitForResponse(r => r.url().endsWith('/spark/read') && r.status() === 503)
    release.resolve()
    await late
  } finally {
    release.resolve()
  }
  await expect(retry).toHaveCount(0)
  expect((await beta.history()).messages).toHaveLength(2)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('a quick return through chat and a brief dialog never count as continuous reading', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta } = await inbox(alice)
  await beta.grantElsewhere()
  const reads: number[] = []
  alice.on('request', request => {
    if (new URL(request.url()).pathname === '/spark/read') reads.push(request.postDataJSON().through)
  })
  await agentEntry(alice, 'beta').click()
  const log = alice.getByRole('log')
  await expect(log).toBeVisible()
  await button(alice, 'Token 用量').click()
  await expect(log).toHaveCount(0)
  const first = await beta.receive('会场已经订好了。')
  await expect.poll(beta.unread).toBe(1)
  await alice.clock.install()
  await alice.clock.pauseAt(new Date(Date.now() + 1000))
  await button(alice, '好友').click()
  await expect(log.getByText(first.text)).toBeInViewport()
  await alice.clock.fastForward(180)
  await agentEntry(alice, 'coco').click()
  await expect(alice.locator('.spark-chat header')).toContainText('@coco')
  await alice.clock.fastForward(500)
  expect(await beta.unread()).toBe(1)
  expect(reads).toEqual([])

  // Open and close the dialog within the original dwell interval. Neither
  // the time before it opened nor a previous incoming row can carry over.
  await agentEntry(alice, 'beta').click()
  await expect(log.getByText(first.text)).toBeInViewport()
  await alice.clock.fastForward(180)
  await button(alice, '聊天设置').click()
  const dialog = alice.getByRole('dialog', { name: '聊天设置' })
  await expect(dialog).toBeVisible()
  await alice.clock.fastForward(50)
  await alice.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await alice.clock.fastForward(180)
  const latest = await beta.receive('开幕礼在下午三点。')
  await expect(log.getByText(latest.text)).toBeInViewport()
  await alice.clock.fastForward(180)
  expect(await beta.unread()).toBe(2)
  expect(reads).toEqual([])
  await alice.clock.resume()
  await expect.poll(beta.unread).toBe(0)
  expect(reads).toEqual([latest.id])
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('a failed access change stays visible and retrying preserves keyboard focus in a short dialog', async ({ pair }) => {
  const { alice } = pair
  await inbox(alice)
  await agentEntry(alice, 'beta').click()
  await alice.setViewportSize({ width: 320, height: 310 })
  await button(alice, '聊天设置').click()
  const dialog = alice.getByRole('dialog', { name: '聊天设置' })
  const access = dialog.getByRole('switch', { name: '允许对方完全访问我的 Agent' })
  const release = Promise.withResolvers<void>()
  await alice.route('**/spark/taskAccess', async route => {
    await release.promise
    await route.fulfill({ status: 503, json: { message: '暂时无法保存授权' } })
  }, { times: 1 })
  try {
    await access.click()
    await expect(access).toBeDisabled()
    await expect(dialog.getByRole('status')).toContainText('正在保存')
  } finally { release.resolve() }
  const alert = dialog.getByRole('alert')
  await expect(alert).toHaveText('暂时无法保存授权')
  await expect(alert).toBeFocused()
  await expect(alert).toBeInViewport({ ratio: 1 })
  await expect(access).not.toBeChecked()
  await access.press('Space')
  await expect(dialog.getByRole('status')).toContainText('已在本机开启')
  await expect(alert).toHaveCount(0)
  await expect(access).toBeFocused({ timeout: 1500 })

  // A slow save must not reclaim focus after the user has moved elsewhere.
  const close = dialog.getByRole('button', { name: '关闭' })
  const revoke = Promise.withResolvers<void>()
  await alice.route('**/spark/taskAccess', async route => {
    await revoke.promise
    await route.continue()
  }, { times: 1 })
  try {
    await access.press('Space')
    await expect(access).toBeDisabled()
    await close.focus()
  } finally { revoke.resolve() }
  await expect(dialog.getByRole('status')).toContainText('未开启')
  await expect(close).toBeFocused()
})

test('covered chat reads only the latest visible tail after dialogs and the drawer close', async ({ pair }) => {
  const bob = await pair.openBob()
  const { beta, coco } = await inbox(bob)
  await beta.grantElsewhere()
  await coco.grantElsewhere()
  await agentEntry(bob, 'beta').click()
  const log = bob.getByRole('log', { includeHidden: true })
  const reads: number[] = []
  bob.on('request', request => {
    if (new URL(request.url()).pathname === '/spark/read') reads.push(request.postDataJSON().through)
  })

  await button(bob, '聊天设置').click()
  const settings = bob.getByRole('dialog', { name: '聊天设置' })
  await expect(settings).toBeVisible()
  const first = await beta.receive('设置里看不到这条消息。')
  await expect(log).toContainText(first.text)
  await coco.receive('另一位好友发来的消息。')
  expect(await beta.unread()).toBe(1)
  expect(reads).toEqual([])
  await settings.getByRole('button', { name: '关闭' }).click()
  await expect.poll(beta.unread).toBe(0)
  expect(reads).toEqual([first.id])

  await bob.locator('[data-sidebar-opener]').click()
  const nav = bob.getByRole('dialog', { name: '导航' })
  await expect(nav).toHaveAttribute('aria-modal', 'true')
  const second = await beta.receive('导航盖住了聊天。')
  await expect(log).toContainText(second.text)
  await button(bob, '设置').click()
  await expect(button(bob, '个人偏好')).toBeVisible()
  const last = await beta.receive('关闭设置后导航仍然打开。')
  await expect(log).toContainText(last.text)
  await bob.keyboard.press('Escape')
  await expect(button(bob, '个人偏好')).toHaveCount(0)
  await expect(nav).toHaveAttribute('aria-modal', 'true')
  expect(await beta.unread()).toBe(2)
  expect(reads).toEqual([first.id])
  await bob.keyboard.press('Escape')
  await expect(log.getByText(last.text)).toBeInViewport()
  await expect.poll(beta.unread).toBe(0)
  expect(reads).toEqual([first.id, last.id])
  expect(await coco.unread()).toBe(1)
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})

test('the live task queue survives pagination and reads but never crosses friendships', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta, coco, state } = await inbox(alice)
  await beta.grant()
  await coco.grant()
  await beta.allow(true)
  const releaseFirst = pair.holdReply()
  const first = await beta.receive('请帮我确认会议日期。')
  await expect.poll(() => calls.length).toBe(1)
  const other = await coco.receive('帮我查一下活动地点。')
  const second = await beta.receive('还有什么材料要带？' + '清单很长。'.repeat(80))
  for (let i = 1; i <= 54; i++) await beta.ask('交给对方的任务 ' + i)
  const contact = agentEntry(alice, 'beta')
  await expect(contact).toContainText('我：交给对方的任务 54')
  await contactCount(agentEntry(alice, 'beta'), 2, 'pending')
  await expect(agentEntry(alice, 'coco')).toContainText('@coco：' + other.text)
  await contactCount(agentEntry(alice, 'coco'), 1, 'pending')
  await expect(contact).not.toContainText(other.text)
  const latest = await beta.reply((await beta.ask('确认一下地点')).id, '那就周五见，地点不变。')
  await expect(contact).toContainText(latest.text)
  await capture(alice, 'inbox')
  await contact.click()
  await expect.poll(beta.unread).toBe(3)
  await expect(button(alice, '任务队列 2')).toBeVisible()
  await expect(alice.getByText('还有 2 条更早的未读消息')).toBeVisible()
  await button(alice, '全部标为已读').click()
  await expect.poll(beta.unread).toBe(0)
  await expect(alice.getByRole('log')).not.toContainText(first.text)
  const draft = alice.getByLabel('消息', { exact: true })
  await draft.fill('先保留这份草稿')
  await button(alice, '任务队列 2').click()
  const dialog = alice.getByRole('dialog', { name: '任务队列' })
  await expect(dialog).toContainText(first.text)
  await expect(dialog).not.toContainText(other.text)
  await expect(dialog).toContainText('正在执行')
  await capture(alice, 'pending')
  const action = (name: string) => dialog.getByRole('button', { name, exact: true })
  const viewport = alice.viewportSize()!
  await alice.setViewportSize({ width: 568, height: 320 })
  await action('下一条').click()
  await expect(dialog).toContainText(second.text)
  await expect(dialog.getByText('排队中')).toBeInViewport({ ratio: 0.99 })
  await expect(action('停止任务')).toHaveCount(0)
  await action('上一条').click()
  await expect(action('停止任务')).toBeInViewport({ ratio: 0.99 })
  await alice.setViewportSize(viewport)
  await expect(dialog).toContainText(first.text)
  expect((await state()).answering).toEqual([first.id])
  const releaseNext = pair.holdReply()
  releaseFirst()
  try {
    await expect(dialog).toContainText(second.text, { timeout: 40000 })
    await expect.poll(async () => (await beta.history()).messages.at(-1)?.replyTo).toBe(first.id)
    await expect.poll(async () => (await state()).answering).toEqual([other.id])
    expect(calls[0].tools?.map(t => t.function.name)).toContain('read')
    const input = JSON.stringify(calls[0].messages)
    expect(input).toContain(first.text)
    expect(input).toContain('SPARK_TEST_PERSONAL')
    expect(JSON.stringify((await beta.history()).messages)).not.toContain('SPARK_TEST_PERSONAL')
    for (const text of [other.text, second.text, latest.text, '先保留这份草稿']) expect(input).not.toContain(text)
    expect((await state()).pending).toEqual([other.id, second.id])
    await action('关闭').click()
    await expect(draft).toHaveValue('先保留这份草稿')
    await button(alice, '任务队列 1').click()
    await expect(dialog).toContainText(second.text)
    await beta.remove()
    await expect(dialog).toHaveCount(0)
    await expect(contact).toHaveCount(0)
    await beta.request()
    await button(alice, '好友申请').click()
    const requests = alice.getByRole('dialog', { name: '好友申请' })
    await requests.getByRole('button', { name: '同意' }).click()
    await expect(requests.getByRole('status')).toContainText('已添加好友')
    await requests.getByRole('button', { name: '关闭' }).click()
    await expect(contact).toBeVisible()
    await expect(agentEntry(alice, 'beta')).not.toHaveAccessibleDescription(/任务队列/)
    await expect(agentEntry(alice, 'beta').getByTitle(/任务队列/)).toHaveCount(0)
    await contact.click()
    await expect(draft).toHaveValue('')
    await expect(draft).toBeDisabled()
    expect((await state()).pending).toEqual([other.id])
    expect(await coco.unread()).toBe(1)
  } finally { releaseNext() }
  await expect.poll(async () => (await coco.history()).messages.at(-1)?.replyTo).toBe(other.id)
  expect(calls).toHaveLength(2)
  expect(JSON.stringify(calls)).not.toContain(second.text)
  expect(errors).toEqual([])
})

test('stopping never retries execution and an unconfirmed result can only resend its original text', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta, state } = await inbox(alice)
  await beta.grant()
  await agentEntry(alice, 'beta').click()
  const log = alice.getByRole('log')
  const release = pair.holdReply()
  const first = await beta.receive('请暂停这个任务。')
  try {
    await expect.poll(() => calls.length).toBe(1)
    await expect(log).toContainText('正在执行')
    await button(alice, '停止任务').click()
    await expect.poll(async () => (await state()).stopped).toContain(first.id)
  } finally { release() }
  await expect(log).toContainText('任务已停止')
  await expect(log.getByRole('button')).toHaveCount(0)
  expect((await beta.history()).messages.map(m => m.kind)).toEqual(['ask'])

  // Fail actual relay writes of results only, leaving the real task and queue intact.
  const db = new DatabaseSync(pair.relayDatabase)
  const result = '这条结果只生成一次。'
  pair.replies.push(result)
  try {
    db.exec("CREATE TRIGGER delivery_failure BEFORE INSERT ON messages WHEN NEW.kind = 'reply' BEGIN SELECT RAISE(ABORT, 'delivery'); END")
    const second = await beta.receive('生成这份简短结论。')
    await expect(log).toContainText('任务结果发送未确认')
    await expect(button(alice, '重发结果')).toBeEnabled()
    expect(calls).toHaveLength(2)
    expect((await beta.history()).messages.map(m => m.kind)).toEqual(['ask', 'ask'])
    const resendId = (await state()).resendIds[second.id]
    expect(resendId).toBeTruthy()
    await capture(alice, 'resend')
    db.exec('DROP TRIGGER delivery_failure')
    const retry = alice.waitForRequest('**/spark/answer')
    await button(alice, '重发结果').click()
    expect((await retry).postDataJSON()).toMatchObject({ id: second.id, resendId })
    await expect(log).toContainText(result)
    await expect(button(alice, '重发结果')).toHaveCount(0)
    expect((await beta.history()).messages).toMatchObject([
      { id: first.id }, { id: second.id }, { kind: 'reply', replyTo: second.id, text: result },
    ])
  } finally { db.close() }
  expect(calls).toHaveLength(2)
  expect(errors).toEqual([])
})

test('tail stays visible across a resize without stealing the reader’s position', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta } = await inbox(alice)
  await beta.allow(true)
  await beta.grantElsewhere()
  await beta.receive('请帮我确认会议日期。')
  for (let i = 1; i <= 55; i++) await beta.receive('议程第 ' + i + ' 项已确认。')
  await contactCount(agentEntry(alice, 'beta'), 56)
  await agentEntry(alice, 'beta').click()
  const log = alice.getByRole('log')
  await button(alice, '全部标为已读').click()
  await expect.poll(beta.unread).toBe(0)
  const last = log.getByText('议程第 55 项已确认。')
  await expect(last).toBeInViewport()
  await alice.setViewportSize({ width: 390, height: 620 })
  await expect.soft(last).toBeInViewport({ timeout: 1500 })
  await button(alice, '聊天设置').click()
  const modal = alice.getByRole('dialog', { name: '聊天设置' })
  await beta.receive('周五下午见。')
  await expect(alice.getByRole('log', { includeHidden: true })).toContainText('周五下午见。')
  expect(await beta.unread()).toBe(1)
  await modal.getByRole('button', { name: '关闭' }).click()
  await expect.poll(beta.unread).toBe(0)
  const reply = log.getByText('周五下午见。', { exact: true })
  await expect(reply).toBeAttached()
  await expect.soft(reply).toBeInViewport({ timeout: 1500 })
  const editor = alice.getByLabel('消息', { exact: true })
  await editor.fill('更改草稿高度\n'.repeat(9))
  await expect.soft(reply).toBeInViewport({ timeout: 1500 })
  const send = button(alice, '发送消息')
  await expect.poll(() => send.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true)
  const bottom = (el: HTMLElement | SVGElement) => el.getBoundingClientRect().bottom
  expect(await send.evaluate(bottom)).toBeCloseTo(await editor.evaluate(bottom), 0)
  await capture(alice, 'tail-mobile')
  await log.evaluate(node => { node.scrollTop = 0 })
  await expect(button(alice, '回到最新消息')).toBeVisible()
  await alice.setViewportSize({ width: 420, height: 740 })
  const newer = await beta.receive('还要带上参会证件。')
  const incoming = log.getByText(newer.text, { exact: true })
  await expect(incoming).toBeAttached()
  await expect(incoming).not.toBeInViewport()
  expect(await beta.unread()).toBe(1)
  await button(alice, '回到最新消息').click()
  await expect(incoming).toBeInViewport()
  await expect.poll(beta.unread).toBe(0)
  expect((await beta.history()).messages.at(-2)?.text).toBe('周五下午见。')
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

async function expectPlainMessages(log: Locator) {
  await expect(log.getByRole('button', { name: /查看原文|查看回复/ })).toHaveCount(0)
  await expect(log.locator('.spark-reference, [data-quote-preview], article [aria-haspopup="dialog"]')).toHaveCount(0)
}

test('identical tasks answered out of order keep their own status and inline replies', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { add } = await inbox(alice)
  const handle = 'w'.repeat(32)
  const peer = await add(handle, '何知夏')
  await peer.allow(true)
  const first = await peer.ask('入口开了吗？')
  const second = await peer.ask(first.text)
  const pending = await peer.ask(first.text)
  const later = await peer.reply(second.id, '十点开放。')
  await agentEntry(alice, handle).click()
  const log = alice.getByRole('log')
  const row = (id: number) => log.locator('[data-message-id="' + id + '"]')
  await expect(row(later.id)).toContainText(later.text)
  await expect(row(first.id)).toContainText('未收到回复')
  await expect(row(second.id)).not.toContainText('未收到回复')
  const answer = await peer.reply(first.id, '<em>未开放</em>\n' + '请从东门绕行。'.repeat(160))
  await expect(row(answer.id)).toHaveAccessibleName('@' + handle + ' 的 Agent')
  await expect(row(answer.id).locator('time')).toHaveAttribute('datetime', new Date(answer.createdAt).toISOString())
  await expect(row(answer.id).locator('.spark-bubble')).toHaveText(answer.text)
  await expect(row(first.id)).not.toContainText('未收到回复')
  await expect(row(pending.id)).toContainText('未收到回复')
  await expect(log.getByText(first.text, { exact: true })).toHaveCount(3)
  await expectPlainMessages(log)
  expect(await log.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('a same-page reply keeps keyboard navigation and the reading position without quoting the task', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta } = await inbox(alice)
  await alice.setViewportSize({ width: 360, height: 740 })
  await beta.allow(true)
  const ask = await beta.ask('请核对安排：' + '交通指引、会场布局和时间。'.repeat(12) + '\n下午三点见。')
  const answer = await beta.reply(ask.id, '已核对。')
  for (let i = 1; i <= 12; i++) await beta.reply((await beta.ask('其他任务 ' + i)).id, '后续结果 ' + i)
  await contactCount(agentEntry(alice, 'beta'), 13)
  await agentEntry(alice, 'beta').click()
  await expect.poll(beta.unread).toBe(0)
  const editor = alice.getByLabel('消息', { exact: true })
  await editor.fill('暂存')
  const log = alice.getByRole('log')
  const article = log.getByRole('article').filter({ hasText: answer.text })
  const bubble = article.locator('.spark-bubble')
  const question = log.getByRole('article', { name: '我', exact: true }).filter({ hasText: ask.text })
  await bubble.scrollIntoViewIfNeeded()
  await expect(button(alice, '回到最新消息')).toBeVisible()
  await expectPlainMessages(log)
  await expect(article).not.toContainText(ask.text)
  await expect(question.locator('time')).toHaveAttribute('datetime', new Date(ask.createdAt).toISOString())
  await bubble.press('ArrowUp')
  await expect(question.locator('.spark-bubble')).toBeFocused()
  await alice.keyboard.press('ArrowDown')
  await expect(bubble).toBeFocused()
  await alice.keyboard.press('Enter')
  await expect(alice.getByRole('dialog', { name: /原文|Agent 回复/ })).toHaveCount(0)
  const top = await log.evaluate(node => node.scrollTop)
  const fresh = await beta.reply((await beta.ask('接着做')).id, '新增结果')
  await expect(log).toContainText(fresh.text)
  expect(await log.evaluate(node => node.scrollTop)).toBe(top)
  await expect(editor).toHaveValue('暂存')
  expect(await beta.unread()).toBe(1)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('a reply to an older task needs no lookup and matches it after normal pagination', async ({ pair }) => {
  const bob = await pair.openBob()
  const { beta, coco } = await inbox(bob)
  await beta.allow(true)
  await beta.ask('先前的另一条提问')
  const ask = await beta.ask('周五的活动是否改到下午？')
  await coco.grantElsewhere()
  await coco.receive('这是另外一位好友发来的消息。')
  for (let i = 1; i <= 55; i++) await beta.reply((await beta.ask('任务 ' + i)).id, '其他结果 ' + i)
  const answer = await beta.reply(ask.id, '是的，改到三点。')
  await contactCount(agentEntry(bob, 'beta'), 56)
  const cursors: StudioApi['history'][0][] = []
  bob.on('request', request => {
    if (new URL(request.url()).pathname !== '/spark/history') return
    const query = request.postDataJSON()
    if (query.before) cursors.push(query)
  })
  await agentEntry(bob, 'beta').click()
  const log = bob.getByRole('log')
  const article = log.getByRole('article').filter({ hasText: answer.text })
  await expect(article).toBeInViewport()
  await expect(log).not.toContainText(ask.text)
  const editor = bob.getByLabel('消息', { exact: true })
  await editor.fill('草稿保留')
  await expectPlainMessages(log)
  await expect(article).toHaveAccessibleName('@beta 的 Agent')
  await expect(log.getByRole('article')).toHaveCount(50)
  expect(cursors).toEqual([])
  expect(await beta.unread()).toBe(56)
  await button(bob, '全部标为已读').click()
  await expect.poll(beta.unread).toBe(0)
  await button(bob, '加载更早消息').click()
  await expect(log.getByRole('article')).toHaveCount(100)
  await button(bob, '加载更早消息').click()
  await expect(log.getByText(ask.text, { exact: true })).toHaveCount(1)
  await expect(log.getByRole('article').filter({ hasText: ask.text })).not.toContainText('未收到回复')
  await expect(log.getByRole('article').filter({ hasText: '先前的另一条提问' })).toContainText('未收到回复')
  await expect(log).not.toContainText('另外一位好友')
  await expectPlainMessages(log)
  expect(cursors).toHaveLength(2)
  const fresh = await beta.reply((await beta.ask('最后的时间呢？')).id, '时间改在三点半。')
  await expect(log).toContainText(fresh.text)
  await expect(editor).toHaveValue('草稿保留')
  expect(await beta.unread()).toBe(1)
  await beta.remove()
  await expect(agentEntry(bob, 'beta')).toHaveCount(0)
  expect(await coco.unread()).toBe(1)
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})
