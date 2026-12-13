import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import type { RuntimeReport } from '../src/shared/studio.ts'
import { startStudio } from '../src/studio/index.ts'
import { createRuntimeInspector } from '../src/studio/inspection.ts'
import { Social } from '../src/studio/social.ts'

async function endpoint(t: TestContext, handler: RequestListener) {
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server[Symbol.asyncDispose]())
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}

test('runtime inspection is owner-only, explicit, credential-free and confined to the configured prefix',
  { timeout: 90_000 }, async t => {
    const requests: string[] = []
    const base = await endpoint(t, (req, res) => {
      requests.push(req.method + ' ' + req.url)
      assert.equal(req.headers.authorization, undefined)
      assert.equal(req.headers.cookie, undefined)
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end('{"ok":true}')
    })
    const home = mkdtempSync(join(tmpdir(), 'spark-inspection-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const app = await startStudio({
      home, relay: base + '/team/prefix/', port: 0, env: {
        SPARK_BASE_URL: base + '/model', SPARK_MODEL: 'private-model', SPARK_API_KEY: 'fixture-key',
        SPARK_PERSONA: 'fixture-private-prompt',
      },
    })
    try {
      const origin = new URL(app.url).origin
      const login = await fetch(app.url, { redirect: 'manual' })
      const cookie = login.headers.get('set-cookie')!.split(';')[0]
      const url = origin + '/spark/inspectRuntime'
      const inspect = (input: unknown, extra: Record<string, string> = {}) => fetch(url, {
        method: 'POST', body: JSON.stringify(input),
        headers: { origin, cookie, 'content-type': 'application/json', 'x-spark-client': '1', ...extra },
      })
      assert.equal((await fetch(url, { headers: { cookie } })).status, 405)
      assert.equal((await inspect({}, { cookie: '' })).status, 401)
      assert.equal((await inspect({}, { origin: base })).status, 403)
      assert.equal((await inspect({}, { 'x-spark-client': '' })).status, 403)
      assert.equal((await inspect({ url: base + '/other' })).status, 400)
      assert.deepEqual(requests, [])
      const start = Date.now()
      const response = await inspect({})
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      const report = await response.json() as RuntimeReport
      assert.ok(report.time >= start && report.time <= Date.now())
      assert.deepEqual(report, {
        time: report.time, webVersion: createRequire(import.meta.url)('@deepseek-ai/dsh-web-app/package.json').version,
        nodeVersion: process.versions.node, storage: 'readable', relay: 'healthy', team: 'signed-out', model: 'configured',
      })
      assert.deepEqual(requests, ['GET /team/prefix/healthz'])
    } finally {
      await app.close()
    }
  })

test('runtime inspection reads team status and default model at the end of each health check', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let model = ''
  let status: RuntimeReport['team'] = 'signed-out'
  const relay = await endpoint(t, (_req, res) => {
    model = model ? '' : 'fixture-model'
    status = status === 'signed-out' ? 'online' : 'signed-out'
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
  })
  const inspect = createRuntimeInspector(db, { relay, get status() { return status } }, () => model)
  const first = await inspect()
  assert.equal(first.team, 'online')
  assert.equal(first.model, 'configured')
  const second = await inspect()
  assert.equal(second.team, 'signed-out')
  assert.equal(second.model, 'missing')
})

test('runtime inspection shares active work and recovers after rejected or stalled responses', { timeout: 15_000 }, async t => {
  const requests: string[] = []
  let mode = 'timeout'
  const relay = await endpoint(t, (req, res) => {
    requests.push(req.url!)
    if (mode === 'timeout') return
    if (mode === 'redirect') return res.writeHead(302, { Location: '/other' }).end()
    res.setHeader('Content-Type', 'application/json')
    res.end(mode)
  })
  const db = new DatabaseSync(':memory:')
  const social = new Social({ db, relay, notify() {}, respond: async () => assert.fail('unexpected model call') })
  t.after(async () => {
    await social.close()
    if (db.isOpen) db.close()
  })
  const inspect = createRuntimeInspector(db, social, () => 'fixture-model')
  const first = inspect()
  assert.equal(inspect(), first)
  assert.equal((await first).relay, 'timeout')
  mode = 'redirect'
  assert.equal((await inspect()).relay, 'unavailable')
  assert.deepEqual(requests, ['/healthz', '/healthz'])
  for (mode of ['bad-json', '{"ok":false}', '{"ok":true,"error":"private"}', ' '.repeat(1024) + '{"ok":true}']) {
    const result = await inspect()
    assert.equal(result.relay, 'invalid')
    assert.doesNotMatch(JSON.stringify(result), /private|fixture|127\.0\.0\.1/)
  }
  mode = '{"ok":true}'
  db.close()
  const recovered = await inspect()
  assert.equal(recovered.relay, 'healthy')
  assert.equal(recovered.storage, 'error')
})
