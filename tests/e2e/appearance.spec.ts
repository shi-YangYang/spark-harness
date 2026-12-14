import { join } from 'node:path'
import type { Locator } from '@playwright/test'
import { test, expect } from './team-fixture.ts'

// Spark desktop surfaces over the native DSH editor. Compare painted colors,
// not two variables a theme override could change together.
const white = 'rgb(255, 255, 255)'
const desktop = {
  light: {
    canvas: white, sidebar: 'rgb(240, 243, 248)', selection: 'rgb(217, 232, 252)', card: white,
    text: 'rgb(15, 17, 21)', caret: 'rgb(65, 118, 230)', accent: 'rgb(8, 89, 181)',
    fill: 'rgb(9, 102, 208)', hover: 'rgb(7, 89, 185)',
  },
  dark: {
    canvas: 'rgb(21, 21, 23)', sidebar: 'rgb(29, 34, 41)', selection: 'rgb(41, 63, 94)', card: 'rgb(35, 42, 50)',
    text: 'rgb(249, 250, 251)', caret: 'rgb(122, 170, 255)', accent: 'rgb(145, 195, 255)',
    fill: 'rgb(24, 116, 220)', hover: 'rgb(34, 110, 242)',
  },
}
type Scheme = keyof typeof desktop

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
    dark: scheme === 'dark', color: white, fill: desktop[scheme].fill,
  })
  async function checkAction(control: Locator, scheme: Scheme, surface: string, foreground = control) {
    const theme = desktop[scheme]
    const name = await control.getAttribute('aria-label') || await control.innerText()
    async function check(state: string, fill: string) {
      await expect(control).toHaveCSS('background-color', fill)
      const action = await paint(foreground)
      expect(action).toEqual({ dark: scheme === 'dark', color: white, fill })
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
    await check('pressed', theme.hover)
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
    await expect(input).toHaveCSS('caret-color', theme.caret)
    await expect(input).toHaveCSS('font-size', '14px')
    // Chromium on macOS serializes BlinkMacSystemFont as "system-ui".
    await expect(input).toHaveCSS('font-family', /^-apple-system, (?:BlinkMacSystemFont|"system-ui"), "Segoe UI", "PingFang SC",/)
    await expect.poll(() => card.evaluate(el => getComputedStyle(el).boxShadow)).toContain(theme.accent + ' 0px 0px 0px 1px')
    const editor = await paint(input)
    expect(editor).toMatchObject({ color: theme.text, fill: theme.card })
    expect(contrast(editor.color, editor.fill)).toBeGreaterThanOrEqual(4.5)
    await shot('native-' + scheme)
    await checkAction(send, scheme, editor.fill, arrow)
  }
  await alice.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await input.click()
  await alice.keyboard.insertText('和朋友一起规划这周的工作')
  await checkComposer('light')
  await button('设置').click()
  await button('深色').click()
  await expect(button('深色')).toHaveAttribute('aria-pressed', 'true')
  await alice.keyboard.press('Escape')
  await checkComposer('dark')
  await alice.reload()
  await expect(button('好友')).toBeVisible()
  await expectSend('dark')
  await button('设置').click()
  await expect(button('深色')).toHaveAttribute('aria-pressed', 'true')
  await button('跟随系统').click()
  await expect(button('跟随系统')).toHaveAttribute('aria-pressed', 'true')
  await alice.keyboard.press('Escape')
  await expectSend('light')
  await alice.emulateMedia({ colorScheme: 'dark' })
  await expectSend('dark')
  await button('好友').click()
  const dialog = alice.getByRole('dialog', { name: '登录团队' })
  const login = dialog.getByRole('button', { name: '登录', exact: true })
  const account = dialog.getByLabel('账号', { exact: true })
  await expect(account).toBeFocused()
  await dialog.getByLabel('密码', { exact: true }).fill('temporary-input')
  await alice.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await button('登录团队').click()
  await expect(dialog.getByLabel('密码', { exact: true })).toHaveValue('')
  await expect(login).toBeVisible()
  await expect(account).toBeFocused()
  for (const scheme of ['dark', 'light'] as const) {
    await alice.emulateMedia({ colorScheme: scheme })
    const theme = desktop[scheme]
    await expect(account).toBeFocused()
    await expect(account.locator('..')).toHaveCSS('border-color', theme.accent)
    const selected = alice.locator('[data-sidebar-scrollport] nav button[aria-current="page"]')
    await expect.poll(() => paint(selected)).toMatchObject({ color: theme.accent, fill: theme.selection })
    await shot('team-' + scheme)
    await checkAction(login, scheme, (await paint(dialog)).fill)
    await account.focus()
  }
  expect(pair.calls).toEqual([])
  expect(errors).toEqual([])
})
