import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import type { WechatLoginView } from '../../src/shared/studio.ts'
import { expect, test } from './team-fixture.ts'

// Harmless single-pixel PNG, not a login code.
const qrPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const entry = (page: Page, name: string) => page.getByRole('navigation', { name: '插件导航' })
  .getByRole('button', { name, exact: true })
const detail = (page: Page) => page.locator('[data-plugin-item-detail="spark-wechat"]')
const disclosure = '查询结果发送给当前模型，完全权限下可直接发送消息和附件。'

test('WeChat opens beside Easy-Search without preloading, cancels on exit and stays available after logout', async ({ pair }) => {
  const { alice, calls, errors } = pair
  const attempt = randomUUID()
  const revision = randomUUID()
  let state: WechatLoginView = { status: 'signed-out' }
  const requests: unknown[] = []
  await alice.route('**/spark/wechat*', async route => {
    const request = route.request()
    const method = new URL(request.url()).pathname.split('/').pop()
    requests.push([method, request.postDataJSON()])
    if (method === 'wechatStart') {
      state = { status: 'waiting', attempt, qrPng, expiresAt: Date.now() + 60_000 }
      return route.fulfill({ json: { status: 'starting', attempt } })
    }
    if (method === 'wechatCancel' || method === 'wechatLogout') state = { status: 'signed-out' }
    return route.fulfill({ json: state })
  })

  const nav = alice.getByRole('navigation', { name: '全局面板' })
  const wechat = nav.getByRole('button', { name: '微信', exact: true })
  await expect(nav.locator(':scope > div:has(button[aria-label="Easy-Search"]) + div')
    .getByRole('button', { name: '微信', exact: true })).toBeVisible()
  expect(requests).toEqual([])
  await wechat.click()
  const panel = alice.getByRole('region', { name: '微信', exact: true })
  await expect(wechat).toHaveAttribute('aria-current', 'page')
  await expect(panel.getByRole('heading', { name: '微信' })).toBeVisible()
  await expect(panel.getByRole('status')).toHaveText('未登录')
  await expect(detail(alice)).toHaveCount(0)
  expect(requests).toEqual([['wechatStatus', {}]])

  await button(alice, '扫码登录').click()
  await expect(panel.getByRole('img', { name: '微信登录二维码' })).toBeVisible()
  await expect(panel.getByText(disclosure)).toBeVisible()
  await button(alice, 'Easy-Search').click()
  await expect(panel).toHaveCount(0)
  await expect.poll(() => requests.at(-1)).toEqual(['wechatCancel', { attempt }])
  state = { status: 'connected', revision, displayName: '小星' }
  await wechat.click()
  await expect(panel.getByRole('status')).toHaveText('已登录 · 小星')
  await button(alice, '退出登录').click()
  await expect(panel.getByRole('status')).toHaveText('未登录')
  await expect(wechat).toBeVisible()
  expect(requests.at(-1)).toEqual(['wechatLogout', { revision }])
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})

test('WeChat uses the native plugin page for scanning, cancelling, retrying and signing out', async ({ pair }) => {
  const { alice, calls, errors } = pair
  let state: WechatLoginView = { status: 'signed-out' }
  const attempts: string[] = []
  const start = Promise.withResolvers<void>()
  const revision = randomUUID()
  const mutations: unknown[] = []
  const reads: unknown[] = []
  await alice.route('**/spark/wechat*', async route => {
    const request = route.request()
    const input = request.postDataJSON()
    const method = new URL(request.url()).pathname.split('/').pop()
    if (method === 'wechatStatus') {
      reads.push(input)
      return route.fulfill({ json: state })
    }
    mutations.push([method, input])
    if (method === 'wechatStart') {
      const attempt = randomUUID()
      attempts.push(attempt)
      await start.promise
      state = { status: 'waiting', attempt, qrPng, expiresAt: Date.now() + 60_000 }
      return route.fulfill({ json: { status: 'starting', attempt } })
    }
    state = { status: 'signed-out' }
    await route.fulfill({ json: state })
  })

  await button(alice, '插件').click()
  const wechat = entry(alice, '微信')
  await expect(wechat).toBeVisible()
  expect(reads).toEqual([])
  await wechat.click()
  const card = detail(alice)
  const image = card.getByRole('img', { name: '微信登录二维码' })
  const scan = button(alice, '扫码登录')
  await expect(scan).toBeVisible()
  await expect(image).toHaveCount(0)
  expect(mutations).toEqual([])
  expect(reads).toEqual([{}])
  try { await scan.dblclick() }
  finally { start.resolve() }
  await expect(image).toHaveJSProperty('naturalWidth', 1)
  await expect(image).toHaveAttribute('src', 'data:image/png;base64,' + qrPng)
  await expect(card.getByText(disclosure)).toBeVisible()
  expect(reads.at(-1)).toEqual({ attempt: attempts[0] })
  await button(alice, '取消登录').click()
  await expect(scan).toBeVisible()
  await expect(image).toHaveCount(0)
  expect(mutations).toEqual([['wechatStart', {}], ['wechatCancel', { attempt: attempts[0] }]])

  await scan.click()
  await expect(image).toBeVisible()
  state = { status: 'expired' }
  await expect(card).toContainText('二维码已过期')
  await expect(image).toHaveCount(0)
  await button(alice, '重新扫码').click()
  await expect(image).toBeVisible()
  state = { status: 'failed' }
  await expect(card.getByRole('alert')).toHaveText('登录失败')
  await expect(image).toHaveCount(0)
  await button(alice, '重新扫码').click()
  await expect(image).toBeVisible()
  expect(attempts).toHaveLength(4)
  expect(reads.at(-1)).toEqual({ attempt: attempts[3] })
  state = { status: 'scanned', attempt: attempts[3] }
  await expect(card).toContainText('请在手机上确认登录')
  await expect(image).toHaveCount(0)
  state = { status: 'connected', revision, displayName: '小星' }
  await expect(card).toContainText('已登录 · 小星')
  await button(alice, '退出登录').click()
  await expect(scan).toBeVisible()
  expect(mutations.at(-1)).toEqual(['wechatLogout', { revision }])
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})

test('WeChat drops stale scans and stops refreshing on exit and owner session loss', async ({ pair }) => {
  const { alice, errors } = pair
  let attempt: string | undefined
  let locked = false
  let reads = 0
  let cancels = 0
  await alice.route('**/spark/wechat*', async route => {
    const request = route.request()
    if (request.url().endsWith('/wechatStart')) {
      attempt = randomUUID()
      return route.fulfill({ json: { status: 'starting', attempt } })
    }
    if (request.url().endsWith('/wechatCancel')) {
      if (request.postDataJSON().attempt === attempt) cancels++
      attempt = undefined
      return route.fulfill({ json: { status: 'signed-out' } })
    }
    reads++
    if (locked) return route.fulfill({ status: 401, json: { code: 'locked', message: '/private/service/secret' } })
    const state: WechatLoginView = attempt
      ? { status: 'waiting', attempt, qrPng, expiresAt: Date.now() + 60_000 }
      : { status: 'signed-out' }
    return route.fulfill({ json: state })
  })
  await button(alice, '插件').click()
  const wechat = entry(alice, '微信')
  await wechat.click()
  const image = detail(alice).getByRole('img', { name: '微信登录二维码' })
  const scan = button(alice, '扫码登录')
  await scan.click()
  await expect(image).toBeVisible()
  await entry(alice, '终端').click()
  await expect.poll(() => cancels).toBe(1)
  await expect(image).toHaveCount(0)
  await alice.clock.install()
  await alice.clock.pauseAt(new Date(Date.now() + 1000))
  const onExit = reads
  await alice.clock.fastForward(15_000)
  expect(reads).toBe(onExit)
  await alice.clock.resume()
  await wechat.click()
  await scan.click()
  await expect(image).toBeVisible()
  // A newer attempt must never populate this page, even if a late reply carries its image.
  attempt = randomUUID()
  await expect(detail(alice).getByRole('alert')).toHaveText('暂时无法确认登录状态')
  await expect(image).toHaveCount(0)
  locked = true
  await button(alice, '重试').click()
  await expect(detail(alice).getByRole('alert')).toContainText('工作台登录已失效')
  await expect(detail(alice)).not.toContainText('/private/service/secret')
  const onLock = reads
  await alice.clock.fastForward(15_000)
  expect(reads).toBe(onLock)
  expect(errors).toEqual([])
})
