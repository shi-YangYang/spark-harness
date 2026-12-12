import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createStudio } from '../src/studio/index.ts'
import type { StudioState } from '../src/shared/studio.ts'

test('workbench serves only public files on its own loopback origin and never publishes model secrets', async t => {
  const home = mkdtempSync(join(tmpdir(), 'spark-http-'))
  const webRoot = join(home, 'web')
  mkdirSync(join(webRoot, 'assets'), { recursive: true })
  writeFileSync(join(webRoot, 'index.html'), '<meta name="spark-nonce" content="__SPARK_NONCE__">')
  writeFileSync(join(webRoot, 'assets', 'app.js'), '/* bundle */')
  const app = createStudio({ home, webRoot, relay: 'http://127.0.0.1:4311', env: { SPARK_API_KEY: 'private-key' } })
  t.after(async () => {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  })
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const origin = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port
  const page = await fetch(origin)
  assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'none'/)
  const nonce = /content="([\w-]{43})"/.exec(await page.text())![1]
  assert.equal(await (await fetch(origin + '/assets/app.js')).text(), '/* bundle */')
  assert.equal((await fetch(origin + '/studio.sqlite')).status, 404)
  if (process.platform !== 'win32') {
    symlinkSync(join(home, 'studio.sqlite'), join(webRoot, 'assets', 'private.js'))
    assert.equal((await fetch(origin + '/assets/private.js')).status, 404)
  }
  const wrongHost = get(origin, { headers: { host: 'rebound.invalid' } })
  const [blocked] = await once(wrongHost, 'response')
  assert.equal(blocked.statusCode, 403)
  blocked.resume()
  const post = (method: string, data: unknown, extra: Record<string, string> = {}) =>
    fetch(origin + '/api/' + method, {
      method: 'POST', body: JSON.stringify(data),
      headers: { origin, 'content-type': 'application/json', 'x-spark-nonce': nonce, ...extra },
    })
  assert.equal((await post('state', {}, { origin: 'https://external.invalid' })).status, 403)
  assert.equal((await post('state', {}, { 'x-spark-nonce': 'bad' })).status, 403)
  assert.equal((await post('state', {}, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post('constructor', {})).status, 404)
  assert.equal((await post('send', { kind: 'reply', text: 'forged' })).status, 400)
  assert.equal((await post('run', { text: ' ' })).status, 400)
  assert.equal((await post('usage', { days: 7 })).status, 200)

  const status = await post('state', {})
  assert.equal(status.status, 200)
  assert.equal(status.headers.get('access-control-allow-origin'), null)
  const state = await status.json() as StudioState
  assert.equal(state.hasKey, true)
  assert.doesNotMatch(JSON.stringify(state), /private-key/)
  const events = await fetch(origin + '/api/events')
  const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader()
  assert.equal((await reader.read()).value, 'data: refresh\n\n')
  assert.equal((await post('settings', { ...state.preferences, apiKey: '', model: 'changed' })).status, 200)
  assert.equal((await reader.read()).value, 'data: refresh\n\n')
  await app.close()
  assert.equal((await reader.read()).done, true)
})

test('relay mode will not listen beyond loopback without an invitation', () => {
  const child = spawnSync(process.execPath, ['src/main.ts', 'relay'], {
    env: { ...process.env, SPARK_RELAY_HOST: '0.0.0.0', SPARK_RELAY_PORT: '0', SPARK_INVITE: '' },
    encoding: 'utf8', timeout: 5000,
  })
  assert.equal(child.status, 1)
  assert.match(child.stderr, /SPARK_INVITE/)
})
