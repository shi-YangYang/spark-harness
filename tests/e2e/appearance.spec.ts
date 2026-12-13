import { join } from 'node:path'
import type { Locator } from '@playwright/test'
import { test, expect } from './team-fixture.ts'

// DSH 0.3.0-rc.1 design-platform.css. Compare the painted controls, not two
// variables that a theme override could change together.
const white = 'rgb(255, 255, 255)'
const ink = 'rgb(15, 17, 21)'
const paper = 'rgb(249, 250, 251)'
const native = {
  light: {
    canvas: white, sidebar: paper, card: white, stroke: 'rgba(0, 0, 0, 0.1)',
    primary: ink, onPrimary: white, accent: 'rgb(65, 118, 230)',
  },
  dark: {
    canvas: 'rgb(21, 21, 23)', sidebar: 'rgb(27, 27, 28)', card: 'rgb(44, 44, 46)',
    stroke: 'rgba(255, 255, 255, 0.12)', primary: paper, onPrimary: ink, accent: 'rgb(122, 170, 255)',
  },
}

async function paint(control: Locator) {
  return control.evaluate(node => {
    // The editor and the sidebar scrollport inherit their visible surface from a parent.
    let surface = node
    while (surface.parentElement && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') {
      surface = surface.parentElement
    }
    return {
      dark: document.body.hasAttribute('data-ds-dark-theme'),
      color: getComputedStyle(node).color,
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
  const expectSend = (scheme: keyof typeof native) => expect.poll(() => paint(send)).toEqual({
    dark: scheme === 'dark', color: white, fill: native[scheme].accent,
  })
  async function checkComposer(scheme: keyof typeof native) {
    const theme = native[scheme]
    await input.focus()
    await expect(input).toBeFocused()
    await expect(send).toBeEnabled()
    await expectSend(scheme)
    await expect(alice.locator('[data-phase="hero"]')).toHaveCSS('background-color', theme.canvas)
    await expect.poll(() => paint(alice.locator('[data-sidebar-scrollport]'))).toMatchObject({ fill: theme.sidebar })
    await expect(input).toHaveCSS('caret-color', theme.accent)
    // Chromium on macOS serializes BlinkMacSystemFont as "system-ui".
    await expect(input).toHaveCSS('font-family', /^-apple-system, (?:BlinkMacSystemFont|"system-ui"), "Segoe UI", "PingFang SC",/)
    await expect.poll(() => card.evaluate(el => getComputedStyle(el).boxShadow)).toContain(theme.stroke)
    const editor = await paint(input)
    const action = await paint(send)
    expect(editor).toMatchObject({ color: theme.primary, fill: theme.card })
    expect(contrast(editor.color, editor.fill)).toBeGreaterThanOrEqual(4.5)
    const boundary = contrast(action.fill, editor.fill)
    expect(boundary).toBeGreaterThanOrEqual(3)
    // The native arrow stays white on the lighter blue in dark mode.
    console.log(scheme, 'arrow/fill', contrast(action.color, action.fill), 'button/card', boundary)
    await shot('native-' + scheme)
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
    const theme = native[scheme]
    await expect.poll(() => paint(login)).toEqual({ dark: scheme === 'dark', color: theme.onPrimary, fill: theme.primary })
    await expect(account.locator('..')).toHaveCSS('border-color', theme.accent)
    await expect(alice.locator('[data-sidebar-scrollport] nav button[aria-current="page"]')).toHaveCSS('color', theme.primary)
    const action = await paint(login)
    expect(contrast(action.color, action.fill)).toBeGreaterThanOrEqual(4.5)
    await shot('team-' + scheme)
  }
  expect(errors).toEqual([])
})
