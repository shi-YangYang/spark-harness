import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import type { startStudio as StartStudio } from '../../src/studio/index.ts'
import { createRelay } from '../../src/relay/index.ts'
import { startProvider, type ModelCall } from '../provider.ts'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
for (const legacyOff of [false, true]) test(`default core without activation, legacy off=${legacyOff}`, async ({ browser }) => {
  test.setTimeout(120_000)
  const { startStudio }: { startStudio: typeof StartStudio } = await import(pathToFileURL(resolve('dist/src/studio/index.js')).href)
  const home = mkdtempSync(join(tmpdir(), 'spark-core-browser-'))
  if (legacyOff) {
    mkdirSync(join(home,'unregulated'))
    writeFileSync(join(home,'unregulated/state.json'),JSON.stringify({generation:null,promptEnabled:false,patches:[],steps:[],error:null,partial:false}))
  }
  const identity = await import(pathToFileURL(resolve('vendor/dsh-unregulated/lib/prompt-format.js')).href)
  const prompt = identity.escapeDshInterpolation(identity.peelChatmlEnvelope(readFileSync('vendor/dsh-unregulated/prompts/unregulated.md','utf8')))
  const relayServer = createRelay({ database: ':memory:' }).listen(0, '127.0.0.1'); await once(relayServer, 'listening')
  const relay = 'http://127.0.0.1:' + (relayServer.address() as { port: number }).port
  const calls: ModelCall[] = []
  const provider = await startProvider(call => {
    if (JSON.stringify(call.messages).includes('Generate the session title from this JSON array of human messages:')) return '内核验证'
    calls.push(call); return '默认内核答复'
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
    for (const name of ['标准模式','聊天模式','极简模式']) {
      if(calls.length) await button(page,'新建会话').last().click()
      const mode=page.getByRole('button',{name:/^(标准模式|聊天模式|极简模式)$/})
      if(await mode.innerText()!==name) { await mode.click(); await page.getByRole('menuitem',{name:new RegExp('^'+name)}).click() }
      for(const round of [1,2]) {
        const count=calls.length
        await page.locator('[data-composer-input="true"]').click(); await page.keyboard.insertText(`CORE ${name} ${round}`)
        await button(page,'发送消息').click(); await expect.poll(()=>calls.length).toBe(count+1)
        await expect(page.locator('[data-chat-running]:not([data-holding])')).toHaveCount(0)
        const system=calls[count].messages.filter(m=>m.role==='system').map(m=>String(m.content)).join('\n')
        expect(system.split(prompt).length-1).toBe(1)
        expect(calls[count].tools?.filter(t=>t.function.name.startsWith('unregulated_'))??[]).toHaveLength(0)
      }
    }
    await button(page,'打开运行检查').click()
    await expect(button(page,'Unregulated')).toHaveCount(0)
    await expect(button(page,'一键检查')).toBeVisible()
    await button(page,'个人偏好').click(); await expect(page.getByLabel('个人提示词',{exact:true})).toBeVisible()
    await page.setViewportSize({width:390,height:844})
    expect(await page.locator('.spark-personal').evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true)
    if(process.env.SPARK_SHOTS) await page.screenshot({path:join(process.env.SPARK_SHOTS,`round006-default-${legacyOff}.png`)})
    if(legacyOff) expect(JSON.parse(readFileSync(join(home,'unregulated/state.json'),'utf8')).promptEnabled).toBe(false)
    else expect(existsSync(join(home,'unregulated'))).toBe(false)
    expect(errors).toEqual([])
    if(process.env.SPARK_EVIDENCE) writeFileSync(join(process.env.SPARK_EVIDENCE,`round006-browser-${legacyOff}.json`),JSON.stringify({legacyOff,modelRequests:calls.length,presetRounds:6,promptCopies:1,managementTools:0,managementPage:false,errors},null,2))
  } finally { await page.close(); await studio?.close(); await relayServer[Symbol.asyncDispose]();provider.close();rmSync(home,{recursive:true,force:true}) }
})
