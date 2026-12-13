import { join } from 'node:path'
import type { Locator } from '@playwright/test'
import { test, expect } from './team-fixture.ts'

/** Check the pixels' source on the upstream control, not just a declared token in our extension. */
async function paint(control: Locator) {
  return control.evaluate(node => {
    const style = getComputedStyle(node)
    const rgb = (value: string) => value.match(/\d+/g)!.slice(0, 3).map(Number)
    function luminance(value: string) {
      const [r, g, b] = rgb(value).map(x => x / 255)
        .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
      return r * 0.2126 + g * 0.7152 + b * 0.0722
    }
    const [r, g, b] = rgb(style.backgroundColor)
    const a = luminance(style.color), z = luminance(style.backgroundColor)
    return {
      dark: document.body.hasAttribute('data-ds-dark-theme'),
      warm: r > g && g > b,
      contrast: (Math.max(a, z) + 0.05) / (Math.min(a, z) + 0.05),
      color: style.backgroundColor,
    }
  })
}

test('ember theme follows native preferences and system changes on the composer and team controls', async ({ pair }) => {
  const { alice, errors } = pair
  const button = (name: string) => alice.getByRole('button', { name, exact: true })
  const shot = async (name: string) => {
    if (process.env.SPARK_SHOTS) {
      await alice.screenshot({ path: join(process.env.SPARK_SHOTS, name + '.png'), animations: 'disabled' })
    }
  }
  const send = button('发送消息')
  await alice.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await alice.locator('[data-composer-input="true"]').click()
  await alice.keyboard.insertText('和朋友一起规划这周的工作')
  await expect(send).toBeEnabled()
  await expect.poll(() => paint(send)).toMatchObject({ dark: false, warm: true })
  const light = await paint(send)
  expect(light.contrast).toBeGreaterThanOrEqual(3)
  await shot('ember-light')
  await button('设置').click()
  await button('深色').click()
  await expect(button('深色')).toHaveAttribute('aria-pressed', 'true')
  await alice.keyboard.press('Escape')
  await expect.poll(() => paint(send)).toMatchObject({ dark: true, warm: true })
  await shot('ember-dark')
  await alice.reload()
  await expect(button('好友')).toBeVisible()
  await expect.poll(() => paint(send)).toMatchObject({ dark: true, warm: true })
  await button('设置').click()
  await expect(button('深色')).toHaveAttribute('aria-pressed', 'true')
  await button('跟随系统').click()
  await expect(button('跟随系统')).toHaveAttribute('aria-pressed', 'true')
  await alice.keyboard.press('Escape')
  await expect.poll(() => paint(send)).toMatchObject({ dark: false, color: light.color })
  await alice.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => paint(send)).toMatchObject({ dark: true, warm: true })
  expect((await paint(send)).contrast).toBeGreaterThanOrEqual(3)
  await button('好友').click()
  const dialog = alice.getByRole('dialog', { name: '登录团队' })
  const login = dialog.getByRole('button', { name: '登录', exact: true })
  await expect(dialog.getByLabel('账号', { exact: true })).toBeFocused()
  await dialog.getByLabel('密码', { exact: true }).fill('temporary-input')
  await alice.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await button('登录团队').click()
  await expect(dialog.getByLabel('密码', { exact: true })).toHaveValue('')
  await expect(login).toBeVisible()
  for (const scheme of ['dark', 'light'] as const) {
    await alice.emulateMedia({ colorScheme: scheme })
    await expect.poll(() => paint(login)).toMatchObject({ dark: scheme === 'dark', warm: true })
    expect((await paint(login)).contrast).toBeGreaterThanOrEqual(4.5)
    await shot('team-' + scheme)
  }
  expect(errors).toEqual([])
})
