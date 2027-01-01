import { join } from 'node:path'
import { createAccount } from '../team-account.ts'
import { expect, test } from './team-fixture.ts'

test('team login: optional DingTalk, cancel and retry, expired settings and password fallback', async ({ pair }) => {
  const { alice: page, relay, calls, errors } = pair
  const dialog = page.getByRole('dialog', { name: '登录 Spark' })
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
  await button('好友').click()
  expect(await (await methods).json()).toEqual({ password: true, dingtalk: false })
  await expect(handle).toBeFocused()
  await expect(dialog).not.toContainText(/注册|创建团队账号|邀请码|昵称|钉钉|团队中转/)
  await expect(dialog).not.toContainText(relay)
  await expect(dialog.locator('[title*="://"], [aria-label*="://"]')).toHaveCount(0)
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

  await button('登录 Spark').click()
  await expect(dingtalk).toBeEnabled()
  await capture('choices')
  await handle.fill('@Test_Owner')
  await password.fill('temporary-input')
  await dingtalk.press('Enter')
  await expect(cancel).toBeFocused()
  await expect(dialog.getByRole('status')).toContainText('等待钉钉授权')
  await expect(dialog.getByRole('status')).toContainText('请在钉钉或浏览器中确认登录')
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
  await button('登录 Spark').click()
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
  await handle.press('Enter')
  await expect(password).toBeFocused()
  await password.fill('fixture-password')
  await button('登录').click()
  await expect(button('添加好友')).toBeVisible()
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})

test('desktop entry: refresh visible options quietly, preserving input and explicit login actions', async ({ page }) => {
  const origin = 'https://spark.test'
  const actions: string[] = []
  const finish = Promise.withResolvers<void>()
  const authorize = Promise.withResolvers<void>()
  let reads = 0
  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 1000))
  for (const file of ['index.html', 'login.css', 'login.js']) {
    await page.route(origin + '/entry/' + file, route => route.fulfill({ path: join('dist', 'web', 'entry', file) }))
  }
  await page.route(origin + '/spark.svg', route => route.fulfill({ path: join('dist', 'web', 'spark.svg') }))
  await page.route(origin + '/spark/*', async route => {
    const method = new URL(route.request().url()).pathname.split('/').at(-1)!
    if (method === 'state') return route.fulfill({ json: { access: { status: 'signin' } } })
    if (method === 'loginMethods') {
      expect(route.request().postDataJSON()).toEqual({})
      reads++
      return route.fulfill({ json: { password: true, dingtalk: reads > 1, unavailable: reads === 1 } })
    }
    actions.push(method)
    if (method === 'loginDingTalk') {
      await authorize.promise
      return route.fulfill({
        status: 403, json: { code: 'dingtalk_disabled', message: '钉钉登录未开启，请使用账号密码登录' },
      })
    }
    if (actions.length === 2) return route.fulfill({
      status: 401, json: { code: 'credentials', message: '账号或密码不正确。' },
    })
    await finish.promise
    await route.fulfill({ status: 503, json: { code: 'offline', message: 'Connection failed: https://relay.example' } })
  })

  await page.setViewportSize({ width: 400, height: 500 })
  await page.goto(origin + '/entry/index.html')
  await page.locator('html').evaluate(element => { element.dataset.sparkPlatform = 'darwin' })
  const provider = page.getByRole('button', { name: '钉钉一键登录' })
  const name = page.getByLabel('账号', { exact: true })
  const password = page.getByLabel('密码', { exact: true })
  await expect(page.getByRole('heading', { name: '登录 Spark Harness', exact: true })).toBeInViewport({ ratio: 1 })
  await expect(page.getByText(/Spark/)).toHaveCount(1)
  await expect(name).toBeFocused()
  await expect(page.getByRole('status')).toContainText('请检查网络')
  await expect(page.getByRole('button', { name: /刷新|重试/ })).toHaveCount(0)
  await name.fill('member')
  await name.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(name).toBeFocused()
  await name.press('Enter')
  await expect(password).toBeFocused()
  await password.fill('fixture-only')
  await page.clock.fastForward(29_999)
  expect(reads).toBe(1)
  await page.clock.fastForward(1)
  await expect(provider).toBeVisible()
  await expect(page.getByText('没有账号？请联系管理员开通。')).toBeInViewport({ ratio: 1 })
  await expect(password).toBeFocused()
  await expect(name).toHaveValue('member')
  await expect(password).toHaveValue('fixture-only')
  await page.clock.fastForward(119_999)
  expect(reads).toBe(2)
  const hide = (hidden: boolean) => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await hide(true)
  await page.clock.fastForward(240_000)
  expect(reads).toBe(2)
  await hide(false)
  await expect.poll(() => reads).toBe(3)
  expect(actions).toEqual([])
  await provider.click()
  try {
    await expect(page.getByRole('status')).toContainText('请在钉钉或浏览器中确认登录')
  } finally { authorize.resolve() }
  await expect(page.getByRole('alert')).toContainText('钉钉登录未开启')
  await expect(provider).toHaveCount(0)
  await password.fill('fixture-only')
  await password.press('Enter')
  await expect(page.getByRole('alert')).toHaveText('账号或密码不正确。')
  await expect(password).toHaveAccessibleDescription('账号或密码不正确。')
  await expect(password).toHaveValue('')
  await expect(password).toBeFocused()
  await expect(name).toHaveValue('member')
  await password.fill('another-attempt')
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(actions).toEqual(['loginDingTalk', 'login'])
  try {
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect.poll(() => actions).toEqual(['loginDingTalk', 'login', 'login'])
    await page.clock.fastForward(240_000)
    expect(reads).toBe(3)
  } finally { finish.resolve() }
  await expect(page.getByRole('alert')).toHaveText('登录未完成，请稍后重试。')
  await expect(page.getByRole('alert')).toBeFocused()
  await expect(password).toHaveValue('')
  expect(actions).toEqual(['loginDingTalk', 'login', 'login'])
  await expect(page.locator('main')).not.toContainText(/团队账号|relay\.example/)
})
