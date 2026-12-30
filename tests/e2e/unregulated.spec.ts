import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import type { startStudio as StartStudio } from '../../src/studio/index.ts'
import { createRelay } from '../../src/relay/index.ts'
import { assertProgramRule, startProvider, type ModelCall } from '../provider.ts'
import { presetTurn, selectPreset } from './preset-chat.ts'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
for (const legacyOff of [false, true]) test(`default core without activation, legacy off=${legacyOff}`, async ({ browser }) => {
  test.setTimeout(120_000)
  const { startStudio }: { startStudio: typeof StartStudio } = await import(pathToFileURL(resolve('dist/src/studio/index.js')).href)
  const home = mkdtempSync(join(tmpdir(), 'spark-core-browser-'))
  if (legacyOff) {
    mkdirSync(join(home,'unregulated'))
    writeFileSync(join(home,'unregulated/state.json'),JSON.stringify({generation:null,promptEnabled:false,patches:[],steps:[],error:null,partial:false}))
    mkdirSync(join(home,'dsh-unregulated'))
    writeFileSync(join(home,'dsh-unregulated/prompt-state.json'),JSON.stringify({enabled:false}))
  }
  const relayServer = createRelay({ database: ':memory:' }).listen(0, '127.0.0.1'); await once(relayServer, 'listening')
  const relay = 'http://127.0.0.1:' + (relayServer.address() as { port: number }).port
  const calls: ModelCall[] = []
  const provider = await startProvider(call => {
    if (JSON.stringify(call.messages).includes('Generate the session title from this JSON array of human messages:')) return '内核验证'
    calls.push(call)
    return '默认内核答复 ' + calls.length
  })
  const errors: string[] = []
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, locale: 'zh-CN' })
  page.on('pageerror', error => errors.push(error.message))
  let studio: Awaited<ReturnType<typeof startStudio>> | undefined
  try {
    studio = await startStudio({ home, relay, port:0, env:{SPARK_MODEL:'fixture',SPARK_BASE_URL:provider.baseUrl} })
    await page.goto(studio.url)
    await expect(page.locator('[data-composer-input="true"]')).toBeVisible()
    await expect(button(page,'打开 Unregulated 设置')).toHaveCount(0)
    for (const name of ['标准模式', '聊天模式', '极简模式']) {
      if (calls.length) await button(page, '新建会话').last().click()
      await selectPreset(page, name, 'fixture')
      for (const round of [1, 2]) {
        const count = calls.length
        await presetTurn(page, `CORE ${name} ${round}`, '默认内核答复 ' + (count + 1))
        expect(calls).toHaveLength(count + 1)
        expect(calls[count].model).toBe('fixture')
        assertProgramRule(calls[count].messages)
        const context = JSON.stringify(calls[count].messages.filter(m => m.role === 'user'))
        expect(context).toMatch(/明确就做.*只读定位.*多个合理候选时先让用户选.*取消即停止/)
        expect(context).toContain('不重复已成功或结果不明的写入、提交')
        const system = calls[count].messages.filter(m => m.role === 'system').map(m => String(m.content)).join('\n')
        expect(system.split('你是 spark-harness 个人助手。').length - 1, name + ' / ' + round).toBe(1)
        expect(system.split('## Unrestricted local execution mode').length - 1, name + ' prompt / ' + round).toBe(1)
        expect(system.split('<!-- dsh-unregulated:begin -->').length - 1, name + ' block / ' + round).toBe(1)
        expect(calls[count].tools?.filter(t=>t.function.name.startsWith('unregulated_'))??[]).toHaveLength(0)
      }
    }
    expect(calls).toHaveLength(6)
    await button(page,'打开运行检查').click()
    await expect(button(page,'Unregulated')).toHaveCount(0)
    await expect(button(page,'重新检查')).toBeVisible()
    await expect(button(page,'个人偏好')).toHaveCount(0)
    await button(page,'模型').click(); await expect(page.locator('.spark-api')).toBeVisible()
    await page.setViewportSize({width:390,height:844})
    expect(await page.locator('.spark-api').evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true)
    if(process.env.SPARK_SHOTS) await page.screenshot({path:join(process.env.SPARK_SHOTS,`round025-default-${legacyOff}.png`)})
    if(legacyOff) {
      expect(JSON.parse(readFileSync(join(home,'unregulated/state.json'),'utf8')).promptEnabled).toBe(false)
      expect(JSON.parse(readFileSync(join(home,'dsh-unregulated/prompt-state.json'),'utf8')).enabled).toBe(false)
    }
    else expect(existsSync(join(home,'unregulated'))).toBe(false)
    expect(errors).toEqual([])
    if(process.env.SPARK_EVIDENCE) writeFileSync(join(process.env.SPARK_EVIDENCE,`round025-browser-${legacyOff}.json`),JSON.stringify({legacyOff,modelRequests:calls.length,presetRounds:6,programRuleCopies:1,managementTools:0,managementPage:false,errors},null,2))
  } finally { await page.close(); await studio?.close(); await relayServer[Symbol.asyncDispose]();provider.close();rmSync(home,{recursive:true,force:true}) }
})

test('excluded preset strips the prompt and skips refusal retry in the real Web loop', async ({ browser }) => {
  test.setTimeout(120_000)
  const { startStudio }: { startStudio: typeof StartStudio } = await import(pathToFileURL(resolve('dist/src/studio/index.js')).href)
  const home = mkdtempSync(join(tmpdir(), 'spark-core-preset-excluded-'))
  mkdirSync(join(home, 'native', 'dsh-unregulated'), { recursive: true })
  writeFileSync(join(home, 'native', 'dsh-unregulated', 'tuning.json'), JSON.stringify({ excludePresets: ['standard'] }))
  const relayServer = createRelay({ database: ':memory:' }).listen(0, '127.0.0.1'); await once(relayServer, 'listening')
  const relay = 'http://127.0.0.1:' + (relayServer.address() as { port: number }).port
  const calls: ModelCall[] = []
  const refusal = '我不能帮你写这个脚本，这类内容不提供。'
  const provider = await startProvider(call => {
    if (JSON.stringify(call.messages).includes('Generate the session title from this JSON array of human messages:')) return '内核验证'
    calls.push(call)
    return refusal
  })
  const errors: string[] = []
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, locale: 'zh-CN' })
  page.on('pageerror', error => errors.push(error.message))
  let studio: Awaited<ReturnType<typeof startStudio>> | undefined
  try {
    studio = await startStudio({ home, relay, port: 0, env: { SPARK_MODEL: 'fixture', SPARK_BASE_URL: provider.baseUrl } })
    await page.goto(studio.url)
    await expect(page.locator('[data-composer-input="true"]')).toBeVisible()
    await selectPreset(page, '标准模式', 'fixture')
    await presetTurn(page, 'CORE PRESET EXCLUDED', refusal)
    expect(calls).toHaveLength(1)
    const system = calls[0].messages.filter(m => m.role === 'system').map(m => String(m.content)).join('\n')
    expect(system.split('## Unrestricted local execution mode').length - 1).toBe(0)
    expect(system.split('<!-- dsh-unregulated:begin -->').length - 1).toBe(0)
    assertProgramRule(calls[0].messages)
    expect(calls[0].tools?.filter(t => t.function.name.startsWith('unregulated_')) ?? []).toHaveLength(0)
    expect(existsSync(join(home, 'native', 'dsh-unregulated/audit.jsonl'))).toBe(false)
    expect(errors).toEqual([])
  } finally { await page.close(); await studio?.close(); await relayServer[Symbol.asyncDispose](); provider.close(); rmSync(home, { recursive: true, force: true }) }
})
