import { expect, type Page } from '@playwright/test'

export async function selectPreset(page: Page, name: string, model: string) {
  await expect(page.getByRole('button', { name: '选择模型，当前 ' + model, exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '选择工作区', exact: true })).toHaveText('workspace')
  const mode = page.getByRole('button', { name: /^(标准模式|聊天模式|极简模式|好友模式)$/ })
  await expect(mode).toBeVisible()
  if (await mode.innerText() !== name) {
    await mode.press('Enter')
    await page.getByRole('menuitem', { name: new RegExp('^' + name) }).press('Enter')
  }
  await expect(mode).toHaveText(name)
  await expect(page.getByRole('menu')).toHaveCount(0)
}

export async function presetTurn(page: Page, text: string, reply: string) {
  // The native composer moves when the workspace and sidebar finish loading.
  const editor = page.locator('[data-composer-input="true"]')
  await expect(editor).toBeEditable()
  await editor.focus()
  await expect(editor).toBeFocused()
  await page.keyboard.insertText(text)
  await expect(editor).toContainText(text)
  const send = page.getByRole('button', { name: '发送消息', exact: true })
  await expect(send).toBeEnabled()
  await send.click()
  await expect(page.getByText(reply, { exact: true }).first()).toBeVisible()
  await expect(page.locator('[data-chat-running]:not([data-holding])')).toHaveCount(0)
}
