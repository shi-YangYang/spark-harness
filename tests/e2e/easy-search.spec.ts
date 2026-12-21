import type { Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { presetTurn, selectPreset } from './preset-chat.ts'
import { expect, test } from './team-fixture.ts'

async function panel(page: Page, action = 'state', data?: object) {
  const origin = new URL(page.url()).origin
  const response = await page.request.fetch(origin + '/api/easy-search/' + action, {
    method: data ? 'POST' : 'GET', headers: { origin }, data,
  })
  expect(response.status(), await response.text()).toBe(200)
  return (await response.json()).value
}

test('Easy-Search: native panel, commands, local tools and persistent opt-out', async ({ pair }) => {
  const { alice, calls, replies } = pair
  const origin = new URL(alice.url()).origin
  const state = await panel(alice)
  expect(state).toMatchObject({
    ns: 'easy-search', version: '0.1.0', writable: true, settings: { provider: 'auto' },
    integration: { searchProvider: 'easy-search', fetchProvider: 'easy-search' },
  })
  expect((await fetch(origin + '/api/easy-search/state')).status).toBe(401)
  const crossSite = await alice.request.post(origin + '/api/easy-search/save', {
    headers: { origin: 'https://other.invalid' }, data: { patch: { provider: 'multi' } },
  })
  expect(crossSite.status()).toBe(403)
  const ready = alice.getByText('已经准备好了', { exact: true })
  await alice.getByRole('button', { name: 'Easy-Search', exact: true }).click()
  await expect(ready).toBeVisible()
  if (process.env.SPARK_SHOTS) await alice.screenshot({
    path: join(process.env.SPARK_SHOTS, '058-easy-search.png'), animations: 'disabled',
  })
  await alice.getByText('高级设置', { exact: true }).click()
  await expect(alice.getByText('搜索方式', { exact: true })).toBeVisible()
  const chat = alice.getByRole('button', { name: '新建会话', exact: true }).last()
  await chat.click()
  await alice.locator('[data-composer-input="true"]').click()
  await alice.keyboard.type('/easy-search')
  const options = alice.getByRole('listbox').getByRole('option')
  await options.filter({ hasText: '打开 Easy-Search 控制面板' }).click()
  await expect(ready).toBeVisible()
  await chat.click()

  // Only this loopback instance is enabled. No live search or paid model call.
  const queries: string[] = []
  const source = createServer((req, res) => {
    const request = new URL(req.url!, 'http://localhost')
    const query = request.searchParams.get('q')!
    queries.push(query)
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      results: [{ title: query, content: query + ' from Spark local fixture', url: 'https://example.org/' + query }],
    }))
  })
  source.listen(0, '127.0.0.1')
  await once(source, 'listening')
  try {
    const url = 'http://127.0.0.1:' + (source.address() as AddressInfo).port
    const patch = { enabledEngines: ['searxng'], searxngInstances: [url] }
    expect((await panel(alice, 'save', { expectedRevision: state.revision, patch })).settings).toMatchObject(patch)
    await selectPreset(alice, '标准模式', 'spark-demo')
    await alice.locator('[data-composer-input="true"]').click()
    await alice.keyboard.type('/easy-search-engine')
    await options.filter({ hasText: '快速选择搜索方式' }).click()
    await options.filter({ hasText: 'SearXNG' }).click()
    await expect.poll(async () => (await panel(alice)).settings.provider).toBe('searxng')
    replies.push({ tool: 'web_search', args: { queries: ['nativequery'] } },
      { tool: 'advanced_search', args: { query: 'pluginquery', engine: 'searxng' } }, '检索完成。')
    await presetTurn(alice, '搜索本地测试条目', '检索完成。')
    const tools = calls[0].tools?.map(tool => tool.function.name)
    expect(tools).toEqual(expect.arrayContaining(['web_search', 'web_fetch', 'advanced_search', 'multi_search']))
    expect(queries).toEqual(['nativequery', 'pluginquery'])
    const results = JSON.stringify(calls.at(-1)!.messages.filter(row => row.role === 'tool'))
    for (const query of queries) expect(results).toContain('https://example.org/' + query)
  } finally {
    await source[Symbol.asyncDispose]()
  }
  await panel(alice, 'web-provider', { search: 'native', fetch: 'native' })
  const restarted = await pair.restartAlice()
  expect(await panel(restarted)).toMatchObject({
    settings: { webIntegration: false, provider: 'searxng' },
    integration: { searchIntegrated: false, fetchIntegrated: false },
  })
  expect(pair.errors).toEqual([])
})
