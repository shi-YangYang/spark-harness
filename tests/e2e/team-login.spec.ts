import { join } from 'node:path'
import { createAccount } from '../team-account.ts'
import { expect, test } from './team-fixture.ts'

test('team login: optional DingTalk, cancel and retry, expired settings and password fallback', async ({ pair }) => {
  const { alice: page, relay, calls, errors } = pair
  const dialog = page.getByRole('dialog', { name: '登录团队' })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const dingtalk = button('钉钉一键登录')
  const cancel = button('取消登录')
  const handle = dialog.getByLabel('账号', { exact: true })
  const password = dialog.getByLabel('密码', { exact: true })
  async function capture(name: string) {
    if (process.env.SPARK_SHOTS) {
      await page.screenshot({ path: join(process.env.SPARK_SHOTS, 'login-' + name + '.png'), animations: 'disabled' })
    }
  }

  const methods = page.waitForResponse('**/spark/loginMethods')
  await button('团队/好友').click()
  expect(await (await methods).json()).toEqual({ password: true, dingtalk: false })
  await expect(handle).toBeFocused()
  await expect(dialog).not.toContainText(/注册|创建团队账号|邀请码|昵称|钉钉/)
  await capture('password')
  await page.keyboard.press('Escape')

  // The desktop/relay handoff has separate loopback coverage. No OS browser
  // should be launched by this renderer test.
  let enabled = true
  const attempts: string[] = []
  const cancelled: string[] = []
  const releases = new Map<string, () => void>()
  await page.route('**/spark/loginMethods', route => route.fulfill({ json: { password: true, dingtalk: enabled } }))
  await page.route('**/spark/cancelDingTalk', async route => {
    const body = route.request().postDataJSON()
    expect(Object.keys(body)).toEqual(['attempt'])
    cancelled.push(body.attempt)
    releases.get(body.attempt)?.()
    await route.fulfill({ json: { ok: true } })
  })
  await page.route('**/spark/loginDingTalk', async route => {
    const body = route.request().postDataJSON()
    expect(Object.keys(body)).toEqual(['attempt'])
    expect(body.attempt).toMatch(/^[a-f0-9-]{36}$/)
    attempts.push(body.attempt)
    if (attempts.length <= 2) {
      await new Promise<void>(resolve => releases.set(body.attempt, resolve))
      return route.abort('aborted')
    }
    const [code, message] = attempts.length === 3 ? ['dingtalk_denied', '未同意钉钉授权，请重试']
      : attempts.length === 4 ? ['dingtalk_expired', '钉钉登录已超时，请重试']
        : ['dingtalk_disabled', '钉钉登录未开启，请使用账号密码登录']
    if (code === 'dingtalk_disabled') enabled = false
    await route.fulfill({ status: code === 'dingtalk_expired' ? 410 : 403, json: { code, message } })
  })

  await button('登录团队').click()
  await expect(dingtalk).toBeEnabled()
  await capture('choices')
  await handle.fill('@Test_Owner')
  await password.fill('temporary-input')
  await dingtalk.press('Enter')
  await expect(cancel).toBeFocused()
  await expect(dialog.getByRole('status')).toContainText('等待钉钉授权')
  await expect(button('登录')).toHaveCount(0)
  await expect.poll(() => attempts.length).toBe(1)
  await capture('waiting')
  await cancel.press('Enter')
  await expect.poll(() => cancelled).toEqual([attempts[0]])
  await expect(handle).toHaveValue('@Test_Owner')
  await expect(password).toHaveValue('')
  await expect(dialog.getByRole('alert')).toHaveCount(0)

  await dingtalk.click()
  await expect.poll(() => attempts.length).toBe(2)
  await page.keyboard.press('Escape')
  await expect.poll(() => cancelled).toEqual(attempts)
  await expect(dialog).toHaveCount(0)
  await button('登录团队').click()
  await expect(password).toHaveValue('')
  await expect(dingtalk).toBeEnabled()
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('body[data-ds-dark-theme]')).toHaveCount(1)
  await capture('dark')
  await page.setViewportSize({ width: 360, height: 420 })
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await dingtalk.scrollIntoViewIfNeeded()
  await expect(dingtalk).toBeInViewport({ ratio: 0.99 })
  await capture('compact')
  for (const message of ['未同意钉钉授权', '登录已超时', '登录未开启']) {
    await dingtalk.click()
    await expect(dialog.getByRole('alert')).toContainText(message)
    await expect(dialog.getByRole('alert')).toBeFocused()
  }
  await expect(dingtalk).toHaveCount(0)
  expect(new Set(attempts).size).toBe(5)
  await createAccount(relay, { handle: 'test_owner', password: 'fixture-password', displayName: '测试成员' })
  await handle.fill('@Test_Owner')
  await password.fill('fixture-password')
  await button('登录').click()
  await expect(button('添加好友')).toBeVisible()
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})
