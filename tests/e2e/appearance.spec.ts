import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { test, expect } from './team-fixture.ts'

// Spark desktop surfaces over the native DSH editor. Compare painted colors,
// not two variables a theme override could change together.
const white = 'rgb(255, 255, 255)'
const desktop = {
  light: {
    canvas: 'rgb(254, 254, 254)', sidebar: 'rgb(243, 243, 245)', selection: 'rgb(246, 227, 217)', card: white,
    text: 'rgb(29, 29, 32)', accent: 'rgb(173, 56, 10)', tint: 'rgb(251, 239, 231)', onFill: white,
    focus: 'rgb(206, 97, 14)',
    fill: 'rgb(203, 71, 13)', hover: 'rgb(182, 59, 8)', pressed: 'rgb(156, 50, 6)',
  },
  dark: {
    canvas: 'rgb(24, 24, 26)', sidebar: 'rgb(33, 33, 36)', selection: 'rgb(71, 51, 40)', card: 'rgb(43, 43, 47)',
    text: 'rgb(245, 245, 247)', accent: 'rgb(255, 157, 101)', tint: 'rgb(57, 47, 41)', onFill: 'rgb(36, 21, 13)',
    focus: 'rgb(255, 172, 105)',
    fill: 'rgb(255, 138, 72)', hover: 'rgb(255, 160, 103)', pressed: 'rgb(247, 123, 53)',
  },
}
type Scheme = keyof typeof desktop

async function duringStartup(page: Page, interact: () => Promise<void>) {
  const release = Promise.withResolvers<void>()
  await page.route('**/api/session/list', async route => {
    await release.promise
    await route.continue()
  }, { times: 1 })
  try {
    await Promise.all([page.waitForRequest('**/api/session/list'), page.reload()])
    await interact()
  } finally {
    release.resolve()
  }
  await expect(page.getByRole('button', { name: '选择模型，当前 spark-demo' })).toBeVisible()
}

async function paint(control: Locator) {
  return control.evaluate(node => {
    // The arrow, editor and sidebar scrollport have transparent backgrounds.
    let surface = node
    while (surface.parentElement && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') {
      surface = surface.parentElement
    }
    return {
      dark: document.body.hasAttribute('data-ds-dark-theme'),
      color: node instanceof SVGElement ? getComputedStyle(node).fill : getComputedStyle(node).color,
      fill: getComputedStyle(surface).backgroundColor,
    }
  })
}

function contrast(foreground: string, background: string) {
  function luminance(value: string) {
    const [r, g, b] = value.match(/\d+/g)!.map(x => Number(x) / 255)
      .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
    return r * 0.2126 + g * 0.7152 + b * 0.0722
  }
  const a = luminance(foreground), b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

test('native theme follows saved preferences and system changes on the composer and team controls', async ({ pair }) => {
  const { alice, errors } = pair
  const button = (name: string) => alice.getByRole('button', { name, exact: true })
  const shot = async (name: string) => {
    if (process.env.SPARK_SHOTS) {
      await alice.screenshot({ path: join(process.env.SPARK_SHOTS, name + '.png'), animations: 'disabled' })
    }
  }
  const input = alice.locator('[data-composer-input="true"]')
  const card = alice.locator('[data-composer-card]')
  const send = button('发送消息')
  const arrow = send.locator('svg > path')
  const expectSend = (scheme: Scheme) => expect.poll(() => paint(arrow)).toEqual({
    dark: scheme === 'dark', color: desktop[scheme].onFill, fill: desktop[scheme].fill,
  })
  async function checkPreference(name: string, scheme: Scheme) {
    const choice = button(name)
    const theme = desktop[scheme]
    await expect(choice).toHaveAttribute('aria-pressed', 'true')
    await expect(choice).toHaveCSS('border-color', theme.focus)
    await expect.poll(() => paint(choice)).toEqual({ dark: scheme === 'dark', color: theme.accent, fill: theme.tint })
  }
  async function checkAction(control: Locator, scheme: Scheme, surface: string, foreground = control) {
    const theme = desktop[scheme]
    const name = await control.getAttribute('aria-label') || await control.innerText()
    async function check(state: string, fill: string) {
      await expect(control).toHaveCSS('background-color', fill)
      const action = await paint(foreground)
      expect(action).toEqual({ dark: scheme === 'dark', color: theme.onFill, fill })
      const label = contrast(action.color, action.fill)
      const boundary = contrast(action.fill, surface)
      expect(label).toBeGreaterThanOrEqual(4.5)
      expect(boundary).toBeGreaterThanOrEqual(3)
      console.log(scheme, name, state, 'label/fill', label, 'button/surface', boundary)
    }
    await check('enabled', theme.fill)
    await control.hover()
    await check('hover', theme.hover)
    await alice.mouse.down()
    await check('pressed', theme.pressed)
    // Release away from the button: this test must not send a message or submit credentials.
    await alice.mouse.move(0, 0)
    await alice.mouse.up()
  }
  async function checkComposer(scheme: Scheme) {
    const theme = desktop[scheme]
    await input.focus()
    await expect(input).toBeFocused()
    await expect(send).toBeEnabled()
    await expect(alice.locator('[data-phase="hero"]')).toHaveCSS('background-color', theme.canvas)
    await expect.poll(() => paint(alice.locator('[data-sidebar-scrollport]'))).toMatchObject({ fill: theme.sidebar })
    await expect(input).toHaveCSS('caret-color', theme.accent)
    await expect(input).toHaveCSS('font-size', '14px')
    // Chromium on macOS serializes BlinkMacSystemFont as "system-ui".
    await expect(input).toHaveCSS('font-family', /^-apple-system, (?:BlinkMacSystemFont|"system-ui"), "Segoe UI", "PingFang SC",/)
    await expect.poll(() => card.evaluate(el => getComputedStyle(el).boxShadow)).toContain(theme.focus + ' 0px 0px 0px 1px')
    const editor = await paint(input)
    expect(editor).toMatchObject({ color: theme.text, fill: theme.card })
    expect(contrast(theme.focus, editor.fill)).toBeGreaterThanOrEqual(3)
    expect(contrast(editor.color, editor.fill)).toBeGreaterThanOrEqual(4.5)
    await shot('native-' + scheme)
    await checkAction(send, scheme, editor.fill, arrow)
  }
  await alice.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await input.click()
  await alice.keyboard.insertText('和朋友一起规划这周的工作')
  await checkComposer('light')
  await button('设置').click()
  await checkPreference('跟随系统', 'light')
  await button('深色').click()
  await checkPreference('深色', 'dark')
  await alice.keyboard.press('Escape')
  await checkComposer('dark')
  await duringStartup(alice, async () => {
    await expect(button('团队/好友')).toBeVisible()
    await expectSend('dark')
    await button('设置').click()
    await checkPreference('深色', 'dark')
  })
  await checkPreference('深色', 'dark')
  await button('跟随系统').click()
  await checkPreference('跟随系统', 'light')
  await alice.keyboard.press('Escape')
  await expectSend('light')
  await alice.emulateMedia({ colorScheme: 'dark' })
  await expectSend('dark')
  await button('团队/好友').click()
  const dialog = alice.getByRole('dialog', { name: '登录 Spark' })
  const login = dialog.getByRole('button', { name: '登录', exact: true })
  const account = dialog.getByLabel('账号', { exact: true })
  await expect(account).toBeFocused()
  await dialog.getByLabel('密码', { exact: true }).fill('temporary-input')
  await alice.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await button('登录 Spark').click()
  await expect(dialog.getByLabel('密码', { exact: true })).toHaveValue('')
  await expect(login).toBeVisible()
  await expect(account).toBeFocused()
  for (const scheme of ['dark', 'light'] as const) {
    await alice.emulateMedia({ colorScheme: scheme })
    const theme = desktop[scheme]
    await expect(account).toBeFocused()
    await expect(account.locator('..')).toHaveCSS('border-color', theme.focus)
    await expect(account).toHaveCSS('caret-color', theme.accent)
    const selected = alice.locator('[data-sidebar-scrollport] nav button[aria-current="page"]')
    await expect.poll(() => paint(selected)).toMatchObject({ color: theme.accent, fill: theme.selection })
    const row = await paint(selected)
    expect(contrast(row.color, row.fill)).toBeGreaterThanOrEqual(4.5)
    await shot('team-' + scheme)
    await checkAction(login, scheme, (await paint(dialog)).fill)
    await account.focus()
  }
  expect(pair.calls).toEqual([])
  expect(errors).toEqual([])
})

test('session startup keeps the selected settings draft but respects explicit dismissal', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const button = (name: string) => alice.getByRole('button', { name, exact: true })
  const dialog = alice.locator('[data-shortcut-modal="settings"]')
  const address = dialog.locator('.spark-api-editor').getByLabel('API 地址', { exact: true })
  const draft = 'https://example.invalid/v1'
  await duringStartup(alice, async () => {
    await button('打开运行检查').click()
    await expect(button('运行检查')).toHaveAttribute('aria-current', 'true')
    await button('模型').click()
    await button('添加模型提供商').click()
    await alice.getByRole('tab', { name: '自定义模型 API' }).click()
    await address.fill(draft)
    await expect(address).toBeFocused()
  })
  await expect(dialog).toHaveCount(1)
  await expect(button('模型')).toHaveAttribute('aria-current', 'true')
  await expect(address).toHaveValue(draft)
  await expect(address).toBeFocused()
  await alice.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await duringStartup(alice, async () => {
    await button('打开运行检查').click()
    await expect(dialog).toBeVisible()
    await alice.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })
  await expect(dialog).toHaveCount(0)
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})

test('settings survive a late profile but yield to actual onboarding', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const describe = '**/api/settings/describe'
  const dialog = alice.locator('[data-shortcut-modal="settings"]')
  const section = dialog.getByRole('button', { name: '运行检查', exact: true })
  const openFile = dialog.getByRole('button', { name: '打开配置文件' })
  const step = alice.locator('[data-slot="settings.onboarding"]')

  async function openBeforeProfile(notice: 'current' | 'outdated') {
    const release = Promise.withResolvers<void>()
    await alice.route(describe, async route => {
      await release.promise
      if (notice === 'current') return route.continue()
      // Change only the acknowledgement in the browser response, never the profile.
      const response = await route.fetch()
      const json = JSON.parse(await response.text(), (key, value) =>
        key === 'welcomeNoticeVersion' && typeof value === 'string' ? 'outdated' : value)
      await route.fulfill({ response, json })
    }, { times: 1 })
    const requested = alice.waitForRequest(describe)
    try {
      await duringStartup(alice, async () => {
        await requested
        await alice.getByRole('button', { name: '设置', exact: true }).click()
        await section.click()
        await expect(section).toBeFocused()
      })
      await expect(step).toBeAttached()
      await expect(openFile).toHaveCount(0)
      await expect(dialog).toBeVisible()
      await expect(section).toHaveAttribute('aria-current', 'true')
      await expect(section).toBeFocused()
    } finally {
      release.resolve()
    }
    const response = await (await requested).response()
    expect(response?.status()).toBe(200)
    expect(await response!.finished()).toBeNull()
  }

  await openBeforeProfile('current')
  // Unlike the composer model, this action depends on the applied profile.
  await expect(openFile).toBeVisible()
  await expect(step).toHaveCount(0)
  await expect(section).toHaveAttribute('aria-current', 'true')
  await expect(section).toBeFocused()
  await alice.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await openBeforeProfile('outdated')
  const welcome = alice.getByRole('dialog', { name: '预览版说明' })
  await expect(welcome.getByRole('heading')).toBeFocused()
  await expect(dialog).toHaveCount(1)
  await expect(dialog).toBeHidden()
  await alice.keyboard.press('Tab')
  await expect(welcome.getByRole('button', { name: '继续' })).toBeFocused()
  await alice.keyboard.press('Escape')
  await expect(welcome).toBeVisible()
  await expect(dialog).toHaveCount(1)
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})
