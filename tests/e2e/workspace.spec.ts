import type { Page } from '@playwright/test'
import { join } from 'node:path'
import { test, expect } from './team-fixture.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page, label: string) => page.getByLabel(label, { exact: true })
const bodyText = (page: Page, text: string) => page.getByRole('main').getByText(text, { exact: true }).first()

async function navigate(page: Page, label: string) {
  if ((page.viewportSize()?.width ?? 0) < 600) await button(page, '打开导航').click()
  await button(page, label).click()
}

async function register(page: Page, handle: string, name: string) {
  await navigate(page, '通讯录')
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

async function capture(page: Page, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  if (process.env.SPARK_SHOTS) {
    await page.screenshot({ path: join(process.env.SPARK_SHOTS, name + '.png'), animations: 'disabled' })
  }
}

test('two devices: consent, private chat, manual answer, sharing an assistant draft, automatic reply, remove', async ({ pair }) => {
  const { alice, bob, calls, errors } = pair
  await expect(field(alice, '消息')).toBeVisible()
  await capture(alice, 'home')
  await Promise.all([register(alice, 'alice', '小栀'), register(bob, 'bob', '林屿')])
  await field(alice, '好友账号').fill('bob')
  await button(alice, '发送申请').click()
  await button(bob, '同意').click()
  await alice.getByRole('main').getByRole('button', { name: '与 @bob 聊天' }).click()
  await bob.getByRole('main').getByRole('button', { name: '与 @alice 聊天' }).click()
  await send(alice, '下午好，关于新版本有个问题。')
  await expect(bodyText(bob, '下午好，关于新版本有个问题。')).toBeVisible()
  expect(calls).toHaveLength(0)
  await button(alice, '问助手').click()
  await send(alice, '帮我整理一下讨论提纲。')
  await expect(button(bob, '让助手答复')).toBeVisible()
  expect(calls).toHaveLength(0)
  await button(bob, '让助手答复').click()
  await expect(bodyText(alice, '来自好友助手：已收到提问。')).toBeVisible()
  expect(calls).toHaveLength(1)
  expect(calls[0].tools ?? []).toHaveLength(0)
  await button(bob, '聊天设置').click()
  await field(bob, '自动答复').click()
  await button(bob, '确认开启').click()
  await expect(field(bob, '自动答复')).toHaveAttribute('aria-checked', 'true')
  await button(bob, '关闭').click()

  await navigate(alice, '新建对话')
  await send(alice, '帮我拟一个短问题，确认下次会议日期。')
  await expect(bodyText(alice, '请帮我确认会议日期。')).toBeVisible({ timeout: 45000 })
  await button(alice, '发给好友助手').click()
  await button(alice, '选择 @bob').click()
  await expect(field(alice, '消息')).toHaveValue('请帮我确认会议日期。')
  await expect(bodyText(bob, '请帮我确认会议日期。')).toHaveCount(0)
  expect(calls).toHaveLength(2)
  await button(alice, '发送').click()
  await expect(bodyText(alice, '周五下午见。')).toBeVisible()
  await expect(bodyText(bob, '周五下午见。')).toBeVisible()
  expect(calls).toHaveLength(3)
  expect(calls[1].tools?.length).toBeGreaterThan(0)
  expect(calls[2].tools ?? []).toHaveLength(0)
  expect(JSON.stringify(calls[2].messages)).not.toContain('帮我拟一个短问题')
  await capture(alice, 'friends')
  await capture(bob, 'mobile')
  await button(alice, '聊天设置').click()
  await button(alice, '删除好友').click()
  await button(alice, '确认删除').click()
  await expect(bodyText(bob, '周五下午见。')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('personal session: interactive SDK question, saved settings and usage', async ({ pair }) => {
  const { alice, calls, errors } = pair
  await navigate(alice, '设置')
  await expect(field(alice, '模型名称')).toHaveValue('spark-test')
  await field(alice, '模型名称').fill('spark-demo')
  await button(alice, '保存设置').click()
  await expect(alice.getByText('设置已保存', { exact: true })).toBeVisible()
  await navigate(alice, '新建对话')
  await send(alice, '请帮我确认地点')
  await expect(alice.getByText('选择见面地点', { exact: true })).toBeVisible({ timeout: 45000 })
  await alice.getByText('书店', { exact: true }).click()
  await button(alice, '提交回答').click()
  await expect(bodyText(alice, '地点定在书店。')).toBeVisible()
  expect(calls[0].model).toBe('spark-demo')
  expect(calls).toHaveLength(2)
  await navigate(alice, '用量')
  await expect(bodyText(alice, 'spark-demo')).toBeVisible()
  await capture(alice, 'usage')
  expect(errors).toEqual([])
})
