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
const disclosure = '当前模型可看到微信查询结果。开启「完全权限」后，助手会直接执行你要求的操作，包括拆红包、收款和退回转账，不再逐项确认。'
const setHidden = (page: Page, value: boolean) => page.evaluate(hidden => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}, value)

// Simulate only the local host's connected bit. The scan image and revision must stay in the detail API.
async function watchConnection(page: Page, current: () => WechatLoginView) {
  await page.route('**/spark/state', async route => {
    const state = await (await route.fetch()).json()
    await route.fulfill({ json: { ...state, wechatConnected: current().status === 'connected' } })
  })
  return () => page.evaluate(() => window.dispatchEvent(new Event('spark:update')))
}

test('WeChat opens beside Easy-Search without preloading, cancels on exit and stays available after logout', async ({ pair }) => {
  const { alice, calls, errors } = pair
  let attempt!: string
  const revision = randomUUID()
  let state: WechatLoginView = { status: 'signed-out' }
  const refresh = await watchConnection(alice, () => state)
  const requests: unknown[] = []
  await alice.route('**/spark/wechat*', async route => {
    const request = route.request()
    const method = new URL(request.url()).pathname.split('/').pop()
    requests.push([method, request.postDataJSON()])
    if (method === 'wechatStart') {
      attempt = request.postDataJSON().attempt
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
  await expect(wechat.locator('[data-tone="neutral"]')).toHaveText('未登录')
  await expect(wechat).toHaveAccessibleDescription('未登录')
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
  await expect(wechat).toHaveAccessibleDescription('未登录')
  await expect(panel.getByText(disclosure)).toBeVisible()
  await button(alice, 'Easy-Search').click()
  await expect(panel).toHaveCount(0)
  await expect.poll(() => requests.at(-1)).toEqual(['wechatCancel', { attempt }])
  state = { status: 'connected', revision, displayName: '小星' }
  await refresh()
  await expect(wechat.locator('[data-tone="success"]')).toHaveText('已登录')
  expect(requests.at(-1)).toEqual(['wechatCancel', { attempt }])
  await wechat.click()
  await expect(panel.getByRole('status')).toHaveText('已登录 · 小星')
  await button(alice, '退出登录').click()
  await expect(panel.getByRole('status')).toHaveText('未登录')
  await refresh()
  await expect(wechat).toHaveAccessibleDescription('未登录')
  await expect(wechat).toBeVisible()
  expect(requests.at(-1)).toEqual(['wechatLogout', { revision }])
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})

test('WeChat uses the native plugin page for scanning, cancelling, retrying and signing out', async ({ pair }) => {
  const { alice, calls, errors } = pair
  let state: WechatLoginView = { status: 'signed-out' }
  const refresh = await watchConnection(alice, () => state)
  const sidebar = alice.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '微信', exact: true })
  const attempts: string[] = []
  const start = Promise.withResolvers<void>()
  const revision = randomUUID()
  const mutations: unknown[] = []
  const reads: unknown[] = []
  const resume = Promise.withResolvers<void>()
  let changed = Promise.withResolvers<void>()
  let idle = false
  let images = 0
  function update(next: WechatLoginView) {
    state = next
    changed.resolve()
    changed = Promise.withResolvers<void>()
  }
  await alice.route('**/spark/wechat*', async route => {
    const request = route.request()
    const input = request.postDataJSON()
    const method = new URL(request.url()).pathname.split('/').pop()
    if (method === 'wechatStatus') {
      reads.push(input)
      if ('attempt' in state && input.attempt === state.attempt && input.phase === state.status) {
        if (input.immediate) {
          await resume.promise
          return route.fulfill({ json: { status: 'unchanged' } })
        }
        if (!idle) {
          idle = true
          return route.fulfill({ json: { status: 'unchanged' } })
        }
        await changed.promise
      }
      if (state.status === 'waiting') images++
      return route.fulfill({ json: state })
    }
    mutations.push([method, input])
    if (method === 'wechatStart') {
      const { attempt } = input
      attempts.push(attempt)
      await start.promise
      update({ status: 'waiting', attempt, qrPng, expiresAt: Date.now() + 60_000 })
      return route.fulfill({ json: { status: 'starting', attempt } })
    }
    update({ status: 'signed-out' })
    await route.fulfill({ json: state })
  })

  await button(alice, '插件').click()
  const wechat = entry(alice, '微信')
  await expect(wechat).toBeVisible()
  expect(reads).toEqual([])
  await wechat.click()
  const card = detail(alice)
  await expect(card.getByText('在标准模式下收发微信消息，管理联系人、群聊、朋友圈和收藏。')).toBeVisible()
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
  await expect.poll(() => reads).toEqual([{}, { attempt: attempts[0], phase: 'starting' },
    { attempt: attempts[0], phase: 'waiting' }, { attempt: attempts[0], phase: 'waiting' }])
  await expect(image).toBeVisible()
  await setHidden(alice, true)
  await expect(image).toHaveCount(0)
  try {
    await setHidden(alice, false)
    await expect.poll(() => reads.at(-1)).toEqual({ attempt: attempts[0], phase: 'waiting', immediate: true })
    await expect(image).toHaveCount(0)
  } finally { resume.resolve() }
  await expect(image).toHaveJSProperty('naturalWidth', 1)
  await expect.poll(() => reads.at(-1)).toEqual({ attempt: attempts[0], phase: 'waiting' })
  expect(images).toBe(1)
  await button(alice, '取消登录').click()
  await expect(scan).toBeVisible()
  await expect(image).toHaveCount(0)
  expect(mutations).toEqual([['wechatStart', { attempt: attempts[0] }], ['wechatCancel', { attempt: attempts[0] }]])

  await scan.click()
  await expect(image).toBeVisible()
  update({ status: 'expired' })
  await expect(card).toContainText('二维码已过期')
  await expect(image).toHaveCount(0)
  await button(alice, '重新扫码').click()
  await expect(image).toBeVisible()
  update({ status: 'failed' })
  await expect(card.getByRole('alert')).toHaveText('登录失败')
  await expect(image).toHaveCount(0)
  await button(alice, '重新扫码').click()
  await expect(image).toBeVisible()
  expect(attempts).toHaveLength(4)
  await expect.poll(() => reads.at(-1)).toEqual({ attempt: attempts[3], phase: 'waiting' })
  update({ status: 'scanned', attempt: attempts[3] })
  await expect(card).toContainText('请在手机上确认登录')
  await expect(image).toHaveCount(0)
  await expect.poll(() => reads.at(-1)).toEqual({ attempt: attempts[3], phase: 'scanned' })
  update({ status: 'connected', revision, displayName: '小星' })
  await refresh()
  await expect(card).toContainText('已登录 · 小星')
  await expect(sidebar).toHaveAccessibleDescription('已登录')
  update({ status: 'disconnected' })
  await refresh()
  await expect(sidebar).toHaveAccessibleDescription('未登录')
  await expect(card.getByRole('alert')).toHaveText('微信连接已中断')
  await button(alice, '重新扫码').click()
  await expect(image).toBeVisible()
  expect(attempts).toHaveLength(5)
  expect(new Set(attempts).size).toBe(5)
  const replacement = randomUUID()
  update({ status: 'connected', revision: replacement })
  await refresh()
  await expect(sidebar).toHaveAccessibleDescription('已登录')
  await button(alice, '退出登录').click()
  await expect(scan).toBeVisible()
  await refresh()
  await expect(sidebar).toHaveAccessibleDescription('未登录')
  expect(mutations.at(-1)).toEqual(['wechatLogout', { revision: replacement }])
  expect(calls).toEqual([])
  expect(errors).toEqual([])
})

test('WeChat retries a lost start by reading its own attempt and cancels it even on early exit', async ({ pair }) => {
  const { alice, errors } = pair
  const starts: string[] = []
  const reads: unknown[] = []
  const cancels: string[] = []
  const release = Promise.withResolvers<void>()
  let active: string | undefined
  await alice.route('**/spark/wechat*', async route => {
    const request = route.request()
    const input = request.postDataJSON()
    if (request.url().endsWith('/wechatStart')) {
      starts.push(input.attempt)
      // The first never reached the host. The others were accepted before the response was lost.
      if (starts.length > 1) active = input.attempt
      if (starts.length === 3) await release.promise
      return route.abort()
    }
    if (request.url().endsWith('/wechatCancel')) {
      cancels.push(input.attempt)
      if (active === input.attempt) active = undefined
    } else reads.push(input)
    if (!active) return route.fulfill({ json: { status: 'signed-out' } })
    if (input.attempt !== active) return route.fulfill({ json: { status: 'pending' } })
    if (input.phase === 'waiting') return route.fulfill({ json: { status: 'unchanged' } })
    return route.fulfill({ json: { status: 'waiting', attempt: active, qrPng, expiresAt: Date.now() + 60_000 } })
  })
  const menu = alice.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '微信', exact: true })
  const panel = alice.getByRole('region', { name: '微信', exact: true })
  const image = panel.getByRole('img', { name: '微信登录二维码' })
  const scan = button(alice, '扫码登录')
  await menu.click()
  await scan.click()
  await button(alice, '重试').click()
  await expect(scan).toBeVisible()
  expect(starts).toEqual([expect.any(String)])
  expect(reads).toEqual([{}, { attempt: starts[0] }])

  await scan.click()
  await button(alice, '重试').click()
  await expect(image).toBeVisible()
  expect(starts).toHaveLength(2)
  expect(reads[2]).toEqual({ attempt: starts[1] })
  await button(alice, '取消登录').click()
  await expect(scan).toBeVisible()
  expect(cancels).toEqual([starts[1]])

  try {
    await scan.click()
    await expect.poll(() => starts.length).toBe(3)
    await button(alice, 'Easy-Search').click()
    await expect(panel).toHaveCount(0)
  } finally { release.resolve() }
  await expect.poll(() => cancels).toEqual([starts[1], starts[2]])
  expect(new Set(starts).size).toBe(3)
  active = randomUUID()
  await menu.click()
  await expect(panel.getByRole('status')).toHaveText('已有扫码登录正在进行')
  expect(reads.at(-1)).toEqual({})
  await expect(image).toHaveCount(0)
  await expect(button(alice, '取消登录')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('WeChat waits for the first workbench snapshot and recovers a lost start without reusing a stale QR', async ({ pair }) => {
  const { alice, errors } = pair
  const panel = alice.getByRole('region', { name: '微信', exact: true })
  const image = panel.getByRole('img', { name: '微信登录二维码' })
  const starts: string[] = []
  const cancels: string[] = []
  const reads: unknown[] = []
  const first = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let offline = true
  let fresh = 0
  await alice.route('**/spark/state', async route => {
    await first.promise
    return offline ? route.abort() : route.continue()
  })
  async function interrupt() {
    offline = true
    await alice.evaluate(() => window.dispatchEvent(new Event('spark:update')))
    await expect(panel.getByRole('status')).toHaveText('工作台连接已中断')
    await expect(image).toHaveCount(0)
  }
  await alice.route('**/spark/wechat*', async route => {
    const request = route.request()
    const input = request.postDataJSON()
    if (request.url().endsWith('/wechatStart')) {
      starts.push(input.attempt)
      return route.abort()
    }
    if (request.url().endsWith('/wechatCancel')) {
      cancels.push(input.attempt)
      return route.fulfill({ json: { status: 'signed-out' } })
    }
    reads.push(input)
    if (!starts.length) return route.fulfill({ json: { status: 'signed-out' } })
    if (input.attempt !== starts[0]) return route.fulfill({ json: { status: 'pending' } })
    if (input.phase) return route.fulfill({ json: { status: 'unchanged' } })
    if (++fresh === 2) await release.promise
    return route.fulfill({ json: { status: 'waiting', attempt: starts[0], qrPng, expiresAt: Date.now() + 60_000 } })
  })
  try {
    await alice.reload()
    await alice.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '微信', exact: true }).click()
    await expect(panel.getByRole('status')).toHaveText('正在获取登录状态…')
    await expect(button(alice, '扫码登录')).toHaveCount(0)
  } finally { first.resolve() }
  await expect(panel.getByRole('status')).toHaveText('工作台连接已中断')
  expect(reads).toEqual([])
  offline = false
  await button(alice, '扫码登录').click()
  await expect(button(alice, '重试')).toBeVisible()
  await interrupt()
  offline = false
  await expect(image).toBeVisible()
  expect(reads[1]).toEqual({ attempt: starts[0] })
  try {
    await interrupt()
    const paused = reads.length
    offline = false
    await expect.poll(() => fresh).toBe(2)
    expect(reads.slice(paused)).toEqual([{ attempt: starts[0] }])
    await expect(image).toHaveCount(0)
  } finally { release.resolve() }
  await expect(image).toBeVisible()
  await interrupt()
  await button(alice, 'Easy-Search').click()
  await expect.poll(() => cancels).toEqual([starts[0]])
  expect(starts).toEqual([expect.any(String)])
  expect(errors).toEqual([])
})

test('WeChat rechecks a login lost before the shared snapshot ever showed connected', async ({ pair }) => {
  const { alice, errors } = pair
  let attempt!: string
  const reads: unknown[] = []
  // Both connection changes coalesce into the same offline snapshot.
  const refresh = await watchConnection(alice, () => ({ status: 'signed-out' }))
  await alice.route('**/spark/wechatStart', route => {
    attempt = route.request().postDataJSON().attempt
    return route.fulfill({ json: { status: 'starting', attempt } })
  })
  await alice.route('**/spark/wechatStatus', async route => {
    const query = route.request().postDataJSON()
    reads.push(query)
    if (query.phase === 'starting') return route.fulfill({ json: { status: 'scanned', attempt } })
    if (query.phase === 'scanned') {
      await route.fulfill({ json: { status: 'connected', revision: randomUUID() } })
      return refresh()
    }
    return route.fulfill({ json: { status: reads.length === 1 ? 'signed-out' : 'disconnected' } })
  })
  const menu = alice.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '微信', exact: true })
  const panel = alice.getByRole('region', { name: '微信', exact: true })
  await menu.click()
  await button(alice, '扫码登录').click()
  await expect(panel.getByRole('alert')).toHaveText('微信连接已中断')
  await expect(menu).toHaveAccessibleDescription('未登录')
  expect(reads).toEqual([{}, { attempt, phase: 'starting' }, { attempt, phase: 'scanned' }, {}])
  expect(errors).toEqual([])
})

test('WeChat ignores a delayed connected response after the session is already invalid', async ({ pair }) => {
  const { alice, errors } = pair
  let state: WechatLoginView = { status: 'signed-out' }
  const refresh = await watchConnection(alice, () => state)
  const release = Promise.withResolvers<void>()
  const reads: string[] = []
  await alice.route('**/spark/wechatStatus', async route => {
    const reply = state
    reads.push(reply.status)
    if (reply.status === 'connected') await release.promise
    await route.fulfill({ json: reply })
  })
  const menu = alice.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '微信', exact: true })
  const panel = alice.getByRole('region', { name: '微信', exact: true })
  await menu.click()
  await expect(panel.getByRole('status')).toHaveText('未登录')
  try {
    state = { status: 'connected', revision: randomUUID() }
    await refresh()
    await expect(menu).toHaveAccessibleDescription('已登录')
    await expect.poll(() => reads.at(-1)).toBe('connected')
    state = { status: 'disconnected' }
    await refresh()
    await expect(menu).toHaveAccessibleDescription('未登录')
  } finally { release.resolve() }
  await expect(panel.getByRole('alert')).toHaveText('微信连接已中断')
  expect(reads).toEqual(['signed-out', 'connected', 'disconnected'])
  expect(errors).toEqual([])
})

test('WeChat drops stale scans and stops refreshing on exit and owner session loss', async ({ pair }) => {
  const { alice, errors } = pair
  let attempt: string | undefined
  let locked = false
  let reads = 0
  let cancels = 0
  const release = Promise.withResolvers<void>()
  let hold = false
  await alice.route('**/spark/wechat*', async route => {
    const request = route.request()
    if (request.url().endsWith('/wechatStart')) {
      attempt = request.postDataJSON().attempt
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
    if (hold && request.postDataJSON().phase === 'waiting') {
      hold = false
      await release.promise
    }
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
  hold = true
  await scan.click()
  await expect(image).toBeVisible()
  try {
    await expect.poll(() => hold).toBe(false)
    await setHidden(alice, true)
    await expect(image).toHaveCount(0)
    const onHide = reads
    await alice.clock.fastForward(15_000)
    expect(reads).toBe(onHide)
    // Neither the replacement attempt nor the previous in-flight response may repopulate this view.
    attempt = randomUUID()
    await setHidden(alice, false)
    await expect(detail(alice).getByRole('alert')).toHaveText('暂时无法确认登录状态')
  } finally { release.resolve() }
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
