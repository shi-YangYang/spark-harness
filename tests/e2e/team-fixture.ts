import { test as base, type Page } from '@playwright/test'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { createRelay } from '../../src/relay/index.ts'
import type { createStudio } from '../../src/studio/index.ts'
import { startProvider, type ModelCall } from '../provider.ts'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}

type Pair = { alice: Page; bob: Page; calls: ModelCall[]; errors: string[] }

// Import compiled entry points and serve dist/web; do not depend on a dev server or an owner's home.
async function product(module: 'relay' | 'studio') {
  return import(pathToFileURL(resolve('dist/src/' + module + '/index.js')).href)
}

export const test = base.extend<{ pair: Pair }>({
  pair: async ({ browser }, use) => {
    const relayModule: { createRelay: typeof createRelay } = await product('relay')
    const studioModule: { createStudio: typeof createStudio } = await product('studio')
    const folder = mkdtempSync(join(tmpdir(), 'spark-ui-'))
    const relayServer = relayModule.createRelay({ database: join(folder, 'relay.sqlite') })
    const relay = await listen(relayServer)
    let asked = false
    const model = await startProvider(call => {
      const input = JSON.stringify(call.messages.filter(m => m.role === 'user' || m.role === 'tool'))
      if (!call.tools?.length) {
        if (input.includes('会议日期')) return '周五下午见。'
        return '来自好友助手：已收到提问。'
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
    })
    const studios: ReturnType<typeof createStudio>[] = []
    const pages: Page[] = []
    const errors: string[] = []
    async function open(name: string, width: number) {
      const studio = studioModule.createStudio({
        home: join(folder, name), relay, webRoot: resolve('dist/web'),
        env: { SPARK_MODEL: 'spark-test', SPARK_BASE_URL: model.baseUrl },
      })
      studios.push(studio)
      const url = await listen(studio.server)
      const page = await browser.newPage({ viewport: { width, height: 860 }, locale: 'zh-CN' })
      pages.push(page)
      page.on('pageerror', err => errors.push(err.message))
      await page.goto(url)
      return page
    }
    try {
      const alice = await open('alice', 1360)
      const bob = await open('bob', 390)
      await use({ alice, bob, calls: model.calls, errors })
    } finally {
      await Promise.all(pages.map(page => page.close()))
      await Promise.all(studios.map(studio => studio.close()))
      await relayServer[Symbol.asyncDispose]()
      model.close()
      rmSync(folder, { recursive: true, force: true })
    }
  },
})

export { expect } from '@playwright/test'
