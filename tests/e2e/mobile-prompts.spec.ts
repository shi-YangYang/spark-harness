import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRelay } from '../../src/relay/index.ts'
import { connectMobile } from '../../src/shared/mobile-client.ts'
import { TeamClient } from '../../src/shared/team.ts'
import type { startDesktopStudio as StartDesktopStudio } from '../../src/studio/entry.ts'
import { startProvider, type Answer } from '../provider.ts'
import { adminPassword, createAccount, loginPhone } from '../team-account.ts'

test('mobile: settle native questions and one-time approvals, select a workspace excerpt, and report usage', async ({ page }) => {
  const { startDesktopStudio }: { startDesktopStudio: typeof StartDesktopStudio } =
    await import(pathToFileURL(resolve('dist/src/studio/entry.js')).href)
  const home = mkdtempSync(join(tmpdir(), 'spark-mobile-interaction-'))
  mkdirSync(join(home, 'workspace'))
  writeFileSync(join(home, 'workspace', 'agenda.md'), '活动地点：一楼大厅。')
  writeFileSync(join(home, 'outside.md'), '此文件不在工作区。')
  const server = createRelay({ database: ':memory:', adminPassword }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const relay = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const password = randomUUID()
  await createAccount(relay, { handle: 'member', displayName: '本机', password })
  const { token } = await loginPhone(relay, { handle: 'member', password })
  const phone = new TeamClient(relay, token)
  const place: Answer = { tool: 'ask_user_question', args: {
    questions: [{ id: 'place', question: '选择见面地点', options: [{ label: '书店' }, { label: '咖啡馆' }] }],
  } }
  let next: Answer | undefined = place
  const model = await startProvider(call => {
    if (JSON.stringify(call.messages).includes('Generate the session title')) return '安排会议'
    if (next) {
      const tool = next
      next = undefined
      return tool
    }
    const prompt = JSON.stringify(call.messages.filter(m => m.role === 'user'))
    if (prompt.includes('工作区文件') && prompt.includes('一楼大厅')) return '收到文件节选。'
    const tool = JSON.stringify(call.messages.findLast(m => m.role === 'tool') ?? '')
    if (tool.includes('书店')) return '地点定在书店。'
    if (tool.includes('一楼大厅')) return '已读取活动地点。'
    if (tool.includes('用户已拒绝')) return '这次未读取。'
    if (tool.includes('手机回合不允许')) return '请在电脑上重新发起。'
    return '没有收到预期结果。'
  })
  const desktop = await startDesktopStudio({
    home, relay, port: 0, env: { HOME: home, SPARK_BASE_URL: model.baseUrl, SPARK_MODEL: 'local-test' },
  })
  page.setDefaultTimeout(15000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.name))
  try {
    await page.goto(desktop.url)
    await page.locator('input[name=handle]').fill('member')
    await page.locator('input[name=password]').fill(password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    const list = async () => (await phone.mobile.computers()).computers
    await expect.poll(list, { timeout: 45000 }).toHaveLength(1)
    const computer = (await list())[0].id
    let link = await connectMobile(phone, computer)
    const catalog = await link.call({ action: 'overview' })
    if (catalog.action !== 'overview') throw new Error('missing catalog')
    const workspaceId = catalog.defaultWorkspaceId!
    await expect(page.getByRole('button', { name: '1 台手机已连接' })).toBeVisible()
    const created = await link.call({ action: 'create', workspaceId })
    if (created.action !== 'create') throw new Error('missing session')
    const target = { workspaceId, sessionId: created.session.id }
    expect(await link.call({ action: 'rename', ...target, title: '安排会议' })).toMatchObject({ action: 'rename' })
    expect(await link.call({ action: 'send', ...target, text: '请确认地点' })).toMatchObject({ action: 'send' })
    await page.getByRole('treeitem', { name: /安排会议/ }).click()
    const question = page.getByRole('heading', { name: '选择见面地点' })
    await expect(question).toBeVisible()
    const firstTurn = model.calls.find(call => JSON.stringify(call.messages).includes('请确认地点') &&
      call.tools?.some(tool => tool.function.name === 'ask_user_question'))
    expect(JSON.stringify(firstTurn?.messages)).toContain('问清缺项并等待')
    // Older snapshots remain in the transcript. Only the last one governs this step.
    const latestContext = () => {
      const call = model.calls.findLast(c => c.tools?.some(tool => tool.function.name === 'ask_user_question'))
      const snapshot = call?.messages.findLast(m => m.role === 'user' && JSON.stringify(m.content).includes('问清缺项并等待'))
      expect(snapshot).toBeDefined()
      return JSON.stringify(snapshot?.content)
    }
    const mobilePolicy = /本轮由手机发起或接续。.*ask_user_question.*todo_write.*单次确认.*read.*电脑上重新发起/
    expect(latestContext()).toMatch(mobilePolicy)
    const pending = async () => link.call({ action: 'pending', ...target, draftKeys: true })
    const answer = (promptId: string, index: number) => link.call({
      action: 'respond', ...target, promptId, answer: { kind: 'question', answers: [{ selected: [index] }] },
    })
    const legacy = await link.call({ action: 'pending', ...target })
    if (legacy.action !== 'pending' || !legacy.prompt) throw new Error('missing legacy question')
    expect(legacy.prompt).not.toHaveProperty('draftKey')
    const request = await pending()
    expect(request).toMatchObject({ prompt: { card: { kind: 'question', questions: [{
      question: '选择见面地点', options: [{ label: '书店' }, { label: '咖啡馆' }],
    }] } } })
    if (request.action !== 'pending' || !request.prompt?.draftKey) throw new Error('missing question draft key')
    expect(request.prompt.id).toBe(legacy.prompt.id)
    link = await connectMobile(phone, computer)
    expect(await answer(request.prompt.id, 0)).toEqual({ action: 'error', code: 'not_found' })
    const resumed = await pending()
    if (resumed.action !== 'pending' || !resumed.prompt) throw new Error('lost question')
    expect(resumed.prompt.draftKey).toBe(request.prompt.draftKey)
    expect(resumed.prompt.id).not.toBe(request.prompt.id)
    expect(await answer(request.prompt.draftKey, 0)).toEqual({ action: 'error', code: 'not_found' })
    expect(await answer(resumed.prompt.id, 5)).toEqual({ action: 'error', code: 'invalid_input' })
    expect(await answer(resumed.prompt.id, 0)).toMatchObject({ action: 'respond' })
    await expect(question).toHaveCount(0)
    await expect(page.getByText('地点定在书店。', { exact: true }).first()).toBeVisible()
    expect(await answer(resumed.prompt.id, 0)).toEqual({ action: 'error', code: 'not_found' })
    for (const decision of ['allowed-once', 'rejected'] as const) {
      next = { tool: 'read', args: { file_path: 'agenda.md' } }
      expect(await link.call({ action: 'send', ...target, text: '核对活动地点' })).toMatchObject({ action: 'send' })
      const approval = page.getByText('仅允许本次手机发起的读取。', { exact: true }).first()
      await expect(approval).toBeVisible()
      const dialog = await pending()
      expect(dialog).toMatchObject({ prompt: { card: { kind: 'approval', tool: 'read', reason: '读取工作区文本「agenda.md」。仅允许本次手机发起的读取。' } } })
      if (dialog.action !== 'pending' || !dialog.prompt) throw new Error('missing approval')
      expect(dialog.prompt).not.toHaveProperty('draftKey')
      const respond = () => link.call({
        action: 'respond', ...target, promptId: dialog.prompt!.id, answer: { kind: 'approval', decision },
      })
      expect(await respond()).toMatchObject({ action: 'respond' })
      await expect(approval).not.toBeVisible()
      await expect.poll(() => link.call({ action: 'history', ...target, limit: 1 })).toMatchObject({
        session: { running: false }, messages: [{ text: decision === 'allowed-once' ? '已读取活动地点。' : '这次未读取。' }],
      })
      expect(await respond()).toEqual({ action: 'error', code: 'not_found' })
    }
    const finished = (text: string) =>
      expect.poll(() => link.call({ action: 'history', ...target, limit: 1 })).toMatchObject({
        session: { running: false }, messages: [{ text }],
      })
    next = { tool: 'read', args: { file_path: '../outside.md' } }
    expect(await link.call({ action: 'send', ...target, text: '可用范围' })).toMatchObject({ action: 'send' })
    await finished('请在电脑上重新发起。')
    expect(JSON.stringify(model.calls)).not.toContain('此文件不在工作区。')
    next = { tool: 'write', args: { file_path: 'draft.txt', content: '不应写入。' } }
    expect(await link.call({ action: 'send', ...target, text: '文件操作' })).toMatchObject({ action: 'send' })
    await finished('请在电脑上重新发起。')
    expect(existsSync(join(home, 'workspace', 'draft.txt'))).toBe(false)
    const desktopSend = async (text: string) => {
      await page.locator('[data-composer-input="true"]').click()
      await page.keyboard.insertText(text)
      await page.getByRole('button', { name: '发送消息', exact: true }).click()
    }
    // A phone joining mid-session must not replay completed tasks. Observe
    // real desktop starts and interactive waits without inspecting their text.
    const baseline = await link.call({ action: 'watch', background: true })
    if (baseline.action !== 'watch') throw new Error('missing watch')
    expect(baseline).toMatchObject({ events: [], reset: false })
    let cursor = baseline.cursor
    async function notice(kind: 'question' | 'approval' | 'completed' | 'interrupted') {
      for (let i = 0; i < 5; i++) {
        const update = await link.call({ action: 'watch', background: true, cursor })
        if (update.action !== 'watch' || update.reset || !update.events.length) throw new Error('missing ' + kind)
        cursor = update.cursor
        expect(update.events).toEqual([{ ...target, kind: expect.stringMatching(/^(running|settled|question|approval|completed|interrupted)$/) }])
        if (update.events[0].kind === kind) return
      }
      throw new Error('missing ' + kind)
    }
    // Phone participation in a desktop turn is a one-turn restriction.
    next = { tool: 'ask_user_question', args: {
      questions: [{ id: 'time', question: '何时见面', options: [{ label: '上午' }, { label: '下午' }] }],
    } }
    await desktopSend('选择见面时间')
    await expect(page.getByRole('heading', { name: '何时见面' })).toBeVisible()
    await notice('question')
    expect(latestContext()).not.toContain('本轮由手机发起或接续')
    const desktopQuestion = await pending()
    if (desktopQuestion.action !== 'pending' || !desktopQuestion.prompt) throw new Error('missing desktop question')
    next = { tool: 'read', args: { file_path: 'agenda.md' } }
    expect(await answer(desktopQuestion.prompt.id, 1)).toMatchObject({ action: 'respond' })
    const consent = page.getByText('仅允许本次手机发起的读取。', { exact: true }).first()
    await expect(consent).toBeVisible()
    await notice('approval')
    expect(latestContext()).toMatch(mobilePolicy)
    const dialog = await pending()
    if (dialog.action !== 'pending' || !dialog.prompt) throw new Error('missing desktop consent')
    expect(await link.call({
      action: 'respond', ...target, promptId: dialog.prompt.id, answer: { kind: 'approval', decision: 'rejected' },
    })).toMatchObject({ action: 'respond' })
    await finished('这次未读取。')
    await notice('completed')
    next = { tool: 'read', args: { file_path: 'agenda.md' } }
    await desktopSend('在电脑上重新核对地点')
    await finished('已读取活动地点。')
    await expect(consent).not.toBeVisible()
    expect(latestContext()).not.toContain('本轮由手机发起或接续')
    const listFiles = await link.call({ action: 'files', workspaceId, query: 'AGENDA' })
    if (listFiles.action !== 'files' || !listFiles.entries.length) throw new Error('missing file')
    const preview = await link.call({ action: 'preview', workspaceId, fileId: listFiles.entries[0].id })
    if (preview.action !== 'preview') throw new Error('missing preview')
    expect(preview.text).toContain('一楼大厅')
    expect(await link.call({ action: 'send', ...target, text: '核对附件', attachmentId: preview.attachmentId }))
      .toMatchObject({ action: 'send' })
    await expect.poll(() => link.call({ action: 'history', ...target, limit: 1 })).toMatchObject({
      session: { running: false }, messages: [{ text: '收到文件节选。' }],
    })
    const report = await link.call({ action: 'usage', channel: 'personal', days: 1 })
    expect(report).toMatchObject({ action: 'usage', channel: 'personal', days: 1, models: [{ label: 'local-test' }] })
    expect(JSON.stringify(report)).not.toMatch(/一楼大厅|agenda|session|costUsd|recent/)
    expect(await link.call({ action: 'usage', channel: 'peer', days: 0 })).toMatchObject({ totals: { requests: 0 } })
    next = place
    await desktopSend('再次确认')
    await notice('question')
    await expect(question).toBeVisible()
    const repeated = await pending()
    if (repeated.action !== 'pending' || !repeated.prompt?.draftKey) throw new Error('missing repeated question')
    expect(repeated.prompt.card).toEqual(request.prompt.card)
    expect(repeated.prompt.draftKey).not.toBe(request.prompt.draftKey)
    expect(await link.call({ action: 'stop', ...target })).toMatchObject({ action: 'stop' })
    await notice('interrupted')
    await link.disconnect()
    expect(errors).toEqual([])
  } finally {
    await desktop.close()
    await server[Symbol.asyncDispose]()
    model.close()
    rmSync(home, { force: true, recursive: true })
  }
})
