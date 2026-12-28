import { randomUUID } from 'node:crypto'
import type { StudioState } from '../../src/shared/studio.ts'
import { TeamClient } from '../../src/shared/team.ts'
import { createAccount, provision } from '../team-account.ts'
import { expect, test } from './team-fixture.ts'

test('team directory: search, page and request a friend; clear stale pages on identity and connection changes', async ({ pair }) => {
  const { alice: page, relay, calls, errors } = pair
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const team = page.getByRole('tab', { name: '团队', exact: true })
  const search = page.getByRole('textbox', { name: '搜索团队成员' })
  const bob = page.getByRole('group', { name: '@bob', exact: true })
  const credentials = { handle: 'alice', displayName: '艾琳', password: randomUUID() }
  await createAccount(relay, credentials)
  const peer = await provision(relay, { handle: 'bob', displayName: '小柏', password: randomUUID() })
  const remote = new TeamClient(relay, peer.token)
  await button('好友').click()
  await page.getByLabel('账号', { exact: true }).fill(credentials.handle)
  await page.getByLabel('密码', { exact: true }).fill(credentials.password)
  await button('登录').click()
  await expect(page.getByText('暂无好友')).toBeVisible()
  await expect(team).toHaveCount(0)

  // Only the directory is simulated; friendship requests still use the real local relay.
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  let revision = randomUUID()
  let online = true
  let switched = false
  await page.route('**/spark/state', async route => {
    const state: StudioState = await (await route.fetch()).json()
    const snapshot = state.team.snapshot!
    snapshot.teamRevision = revision
    if (!online) state.team.status = 'offline'
    if (switched) {
      state.team.user = { handle: 'carol', displayName: '小程' }
      snapshot.me = state.team.user
      snapshot.friends = []
    }
    await route.fulfill({ json: state })
  })
  const delayed = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const queries: string[] = []
  let fail = true
  let members = [peer.user, ...Array.from({ length: 30 }, (_, i) => ({ handle: 'peer' + i, displayName: '同事' + i }))]
  await page.route('**/spark/teamMembers', async route => {
    const { q, page, limit } = route.request().postDataJSON()
    queries.push(q)
    if (fail) {
      fail = false
      return route.fulfill({ status: 503, json: { code: 'offline', message: '暂时无法读取成员' } })
    }
    const matching = members.filter(member => member.displayName.includes(q) || '@' + member.handle === q)
    const items = matching.slice((page - 1) * limit, page * limit)
    if (q === '小柏') {
      delayed.resolve()
      await release.promise
    }
    return route.fulfill({ json: { page, limit, total: matching.length, items } })
  })
  await refresh()
  await expect(team).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('alert')).toHaveText('暂时无法读取成员')
  await button('重试').click()
  await expect(bob).toBeVisible()
  await button('下一页').click()
  await expect(page.getByText('同事29', { exact: true })).toBeVisible()
  await expect(bob).toHaveCount(0)
  await page.clock.install()
  const client = await page.context().newCDPSession(page)
  const compose = (text: string) => client.send('Input.imeSetComposition', {
    text, selectionStart: text.length, selectionEnd: text.length,
  })
  queries.length = 0
  await search.fill(' ')
  await expect(page.getByText('2 / 2', { exact: true })).toBeVisible()
  await compose('bucunzai')
  await page.clock.fastForward(300)
  await expect(search).toHaveValue(' bucunzai')
  await expect(page.getByText('同事29', { exact: true })).toBeVisible()
  await client.send('Input.insertText', { text: '不存在' })
  await expect(page.getByRole('status')).toHaveText('没有找到团队成员')
  expect(queries).toEqual(['不存在'])
  await search.fill('@bob')
  await expect(bob).toBeVisible()
  await search.press('ArrowDown')
  await expect(bob.getByRole('button', { name: '添加好友' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('好友账号')).toHaveValue('@bob')
  await button('发送申请').click()
  await expect(page.getByRole('dialog').getByRole('status')).toContainText('已发送好友申请')
  await page.keyboard.press('Escape')
  await expect(bob.getByRole('button', { name: '已发送' })).toBeVisible()
  await remote.friend('accept', 'alice')
  await expect(bob.getByRole('button', { name: '打开会话' })).toBeVisible()
  expect((await remote.snapshot({ agentAccess: true })).friends[0].agentAccess?.allowed).toBe(false)

  await page.getByRole('tab', { name: '好友', exact: true }).click()
  const friend = page.getByRole('textbox', { name: '搜索好友' })
  await friend.fill('bob')
  await compose('xiao')
  await expect(friend).toHaveValue('bobxiao')
  await friend.dispatchEvent('keydown', { key: 'Enter' })
  await expect(friend).toBeFocused()
  await expect(button('打开 @bob 的 Agent 聊天')).toBeVisible()
  await expect(button('添加为好友')).toHaveCount(0)
  await compose('')
  await expect(friend).toHaveValue('bob')
  await team.click()
  await search.fill('@bob')

  await page.setViewportSize({ width: 360, height: 480 })
  // The host switches the sidebar to a drawer asynchronously on resize.
  await expect(bob.getByRole('button')).toBeInViewport({ ratio: 0.99 })
  await expect.poll(() => page.locator('.spark-contacts').evaluate(node =>
    ({ width: node.clientWidth, overflow: node.scrollWidth - node.clientWidth }))).toEqual({ width: 360, overflow: 0 })
  online = false
  await refresh()
  await expect(page.getByText('重新连接后显示团队成员')).toBeVisible()
  await expect(bob).toHaveCount(0)
  online = true
  await refresh()
  await expect(bob).toBeVisible()
  await search.fill('小柏')
  try {
    await delayed.promise
    switched = true
    revision = randomUUID()
    members = []
    await refresh()
    await expect(search).toHaveValue('')
    await expect(page.getByText('同事用钉钉登录后，会显示在这里。')).toBeVisible()
  } finally { release.resolve() }
  await team.press('ArrowRight')
  await expect(page.getByRole('tab', { name: '好友', exact: true })).toBeFocused()
  await expect(search).toHaveCount(0)
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})
