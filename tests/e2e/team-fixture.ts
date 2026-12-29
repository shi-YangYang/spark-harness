import { test as base, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { createRelay } from '../../src/relay/index.ts'
import type { startStudio } from '../../src/studio/index.ts'
import type { UsageReport } from '../../src/shared/studio.ts'
import { startProvider, type Answer, type ModelCall } from '../provider.ts'
import { adminPassword } from '../team-account.ts'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}

type Pair = {
  alice: Page
  aliceDatabase: string
  desktopHome: string
  bobWorkspace: string
  relayDatabase: string
  relay: string
  restartAlice: (persona?: string) => Promise<Page>
  openBob: (persona?: string) => Promise<Page>
  readAfterRestart: () => Promise<UsageReport>
  calls: ModelCall[]
  replies: Answer[]
  modelBaseUrl: string
  titleCalls: ModelCall[]
  errors: string[]
  holdReply: () => () => void
}

// Check the bytes actually loaded by Chromium, not a look-alike DOM or a dependency entry.
const index = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-web-frontend/dist/index.html')
const entry = readFileSync(index, 'utf8').match(/<script [^>]*src="\.\/(assets\/[^"]+\.js)"/)![1]
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const installed = digest(readFileSync(join(dirname(index), entry)))

async function product(module: 'relay' | 'studio') {
  return import(pathToFileURL(resolve('dist/src/' + module + '/index.js')).href)
}

export const test = base.extend<{ pair: Pair }>({
  pair: async ({ browser }, use) => {
    const relayModule: { createRelay: typeof createRelay } = await product('relay')
    const studioModule: { startStudio: typeof startStudio } = await product('studio')
    const folder = mkdtempSync(join(tmpdir(), 'spark-ui-'))
    const relayDatabase = join(folder, 'relay.sqlite')
    const relayServer = relayModule.createRelay({ database: relayDatabase, adminPassword })
    const relay = await listen(relayServer)
    let asked = false
    const calls: ModelCall[] = []
    const replies: Answer[] = []
    const titleCalls: ModelCall[] = []
    // Inspect the native running indicator without relying on a slow machine or a timed response.
    let gate: PromiseWithResolvers<void> | undefined
    function holdReply() {
      gate = Promise.withResolvers<void>()
      return gate.resolve
    }
    async function respond(call: ModelCall): Promise<Answer> {
      const input = JSON.stringify(call.messages.filter(m => m.role === 'user' || m.role === 'tool'))
      // The native session title is an auxiliary model call, not an incoming question.
      if (input.includes('Generate the session title from this JSON array of human messages:') &&
        JSON.stringify(call.messages[0]?.content).includes('Create a concise title for an AI coding-assistant session')) {
        titleCalls.push(call)
        return input.includes('确认地点') ? '确认地点与安排' : '讨论会议日期'
      }
      calls.push(call)
      if (gate) await gate.promise
      if (replies.length) return replies.shift()!
      if (call.messages.some(m => m.role === 'system' && String(m.content).includes('当前发言人：好友 @'))) {
        // DSH can append a user-role time reminder after the actual message.
        const message = call.messages.findLast(m => m.role === 'user' && Array.isArray(m.content) &&
          m.content[0]?.type === 'text' && !m.content[0].text.startsWith('<system-reminder>'))
        const body = message?.content
        return Array.isArray(body) && body[0].text.includes('会议日期') ? '周五下午见。' : '已收到好友任务。'
      }
      if (input.includes('确认地点') && !asked) {
        asked = true
        return {
          tool: 'ask_user_question', args: { questions: [{ id: 'where', question: '选择见面地点',
            options: [{ label: '书店' }, { label: '咖啡馆' }] }] },
        }
      }
      const answer = call.messages.find(m => m.role === 'tool')
      return JSON.stringify(answer ?? '').includes('书店') ? '地点定在书店。' : '请帮我确认会议日期。'
    }
    const model = await startProvider(respond)
    const bobModel = await startProvider(respond)
    const studios: Awaited<ReturnType<typeof startStudio>>[] = []
    const pages: Page[] = []
    const errors: string[] = []
    async function start(name: string, persona = name === 'alice' ? 'SPARK_TEST_PERSONAL' : '') {
      const studio = await studioModule.startStudio({
        home: join(folder, name), relay, port: 0,
        env: {
          HOME: join(folder, name + '-desktop'),
          SPARK_MODEL: 'spark-demo', SPARK_BASE_URL: name === 'alice' ? model.baseUrl : bobModel.baseUrl,
          SPARK_PERSONA: persona,
        },
      })
      studios.push(studio)
      return studio
    }
    async function open(name: string, width: number, persona?: string) {
      const studio = await start(name, persona)
      const page = await browser.newPage({ viewport: { width, height: 860 }, locale: 'zh-CN' })
      pages.push(page)
      // Keep the native workbench from contacting the public catalog during CI.
      await page.route('**/spark/usagePricing', route => route.fulfill({
        json: { rates: {}, expiresAt: Date.now() + 300_000 },
      }))
      page.on('pageerror', err => errors.push(err.message))
      const [bundle] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/' + entry),
        page.goto(studio.url),
      ])
      expect(digest(await bundle.body())).toBe(installed)
      expect(new URL(page.url()).search).toBe('')
      await expect(page).toHaveTitle('Spark Harness')
      await expect(page.locator('[data-composer-input="true"]')).toBeVisible()
      await expect(page.getByRole('button', { name: '选择模型，当前 spark-demo' })).toBeVisible()
      await expect(page.locator('body')).not.toContainText(/DeepSeek Harness|DSH 本地构建|DeepSeek API|插件市场/)
      return page
    }
    try {
      const alice = await open('alice', 1360)
      async function restartAlice(persona?: string) {
        await alice.close()
        await studios[0].close()
        return open('alice', 1360, persona)
      }
      async function readAfterRestart(): Promise<UsageReport> {
        await alice.close()
        await studios[0].close()
        // No browser attaches to the new process: a live conversation can't mask a missing disk record.
        const restored = await start('alice')
        const login = await fetch(restored.url, { redirect: 'manual' })
        expect(login.status).toBe(303)
        const cookie = login.headers.get('set-cookie')!.split(';')[0]
        const origin = new URL(restored.url).origin
        const response = await fetch(origin + '/spark/usage', {
          method: 'POST', headers: { origin, cookie, 'content-type': 'application/json', 'x-spark-client': '1' },
          body: JSON.stringify({ channel: 'personal', days: 0 }),
        })
        expect(response.status).toBe(200)
        return response.json() as Promise<UsageReport>
      }
      await use({
        alice, aliceDatabase: join(folder, 'alice', 'studio.sqlite'), desktopHome: join(folder, 'alice-desktop'),
        restartAlice, openBob: persona => open('bob', 390, persona),
        bobWorkspace: join(folder, 'bob', 'workspace'), relayDatabase, relay,
        calls, replies, titleCalls, errors, holdReply, readAfterRestart, modelBaseUrl: model.baseUrl,
      })
    } finally {
      gate?.resolve()
      await Promise.all(pages.filter(page => !page.isClosed()).map(page => page.close()))
      await Promise.all(studios.map(studio => studio.close()))
      await relayServer[Symbol.asyncDispose]()
      model.close()
      bobModel.close()
      rmSync(folder, { recursive: true, force: true })
    }
  },
})

export { expect }
