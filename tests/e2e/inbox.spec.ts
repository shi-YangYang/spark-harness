import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { TeamClient } from '../../src/shared/team.ts'
import type { StudioApi } from '../../src/shared/studio.ts'
import { test, expect } from './team-fixture.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function capture(page: Page, file: string) {
  if (process.env.SPARK_SHOTS) {
    await page.screenshot({ path: join(process.env.SPARK_SHOTS, file + '.png'), animations: 'disabled' })
  }
}

// Senders use the exported team client, not the UI of the receiving browser.
async function inbox(page: Page) {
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
  await post('register', { handle: 'alpha', displayName: '阿青', password: randomUUID() })
  async function add(handle: string, displayName: string) {
    const account = await guest.register({ handle, displayName, password: randomUUID() })
    const remote = new TeamClient(relay, account.token)
    await remote.friend('request', 'alpha')
    await post('friend', { handle, action: 'accept' })
    const current = async () => (await state()).snapshot?.friends.find(f => f.handle === handle)
    const friendshipId = (await current())!.friendshipId
    return {
      unread: async () => (await current())?.unread,
      receive: (text: string, kind: 'text' | 'ask' = 'text') => remote.send({
        to: 'alpha', friendshipId, text, kind, clientId: randomUUID(),
      }),
      send: (text: string) => post('send', { peer: handle, friendshipId, text, kind: 'text', clientId: randomUUID() }),
      history: () => remote.history('alpha'),
    }
  }
  const beta = await add('beta', '何知夏')
  const coco = await add('coco', '小周')
  if (!await button(page, '好友').isVisible()) await button(page, '打开侧边栏').click()
  await button(page, '好友').click()
  return { beta, coco, state }
}

test('history does not silently acknowledge a gap or apply a read cursor to another friendship', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const { beta, coco, state } = await inbox(alice)
  const early = await beta.receive('帮我确认周五的会议时间。', 'ask')
  await coco.receive('明早八点半见。')
  for (let n = 1; n <= 55; n++) await beta.receive('本次迭代的第 ' + n + ' 条讨论')
  await expect(alice.getByText('56 条未读', { exact: true })).toBeVisible()
  await button(alice, '与 @beta 聊天').click()
  await expect(alice.getByRole('log').getByRole('article')).toHaveCount(50)
  await expect(alice.getByText('还有 6 条更早的未读消息')).toBeVisible()
  expect(await beta.unread()).toBe(56)
  await capture(alice, 'unread-gap')
  await button(alice, '全部标为已读').click()
  await expect.poll(beta.unread).toBe(0)
  expect(await coco.unread()).toBe(1)
  expect((await state()).pending).toContain(early.id)
  expect(calls).toHaveLength(0)
  expect(errors).toEqual([])
})

test('narrow chat counts only incoming rows and goes to the first older unread before returning to the tail', async ({ pair }) => {
  const bob = await pair.openBob()
  const { beta } = await inbox(bob)
  for (let n = 1; n <= 48; n++) await beta.receive('讨论 ' + n)
  for (let n = 1; n <= 5; n++) await beta.send('补充 ' + n)
  await expect(bob.getByText('48 条未读', { exact: true })).toBeVisible()
  await button(bob, '与 @beta 聊天').click()
  await expect(bob.getByText('还有 3 条更早的未读消息')).toBeVisible()
  expect(await beta.unread()).toBe(48)
  await capture(bob, 'unread-gap-mobile')
  await button(bob, '加载更早未读').click()
  const log = bob.getByRole('log')
  await expect(log.getByText('讨论 1', { exact: true })).toBeInViewport()
  await expect(log.getByRole('article')).toHaveCount(53)
  expect(await beta.unread()).toBe(48)
  await button(bob, '回到最新消息').click()
  await expect(log.getByText('补充 5', { exact: true })).toBeInViewport()
  await expect.poll(beta.unread).toBe(0)
  expect(pair.calls).toHaveLength(0)
  expect(pair.errors).toEqual([])
})
