import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { remoteRelayUrl, sparkEnvironment } from '../src/shared/environment.ts'
import { relayAuthority } from '../src/shared/relay-ca.ts'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'spark-env-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('environment: select the installation file, not an unrelated workspace .env', t => {
  const root = fixture(t)
  const cwd = join(root, 'workspace')
  mkdirSync(cwd)
  mkdirSync(join(root, 'src/shared'), { recursive: true })
  copyFileSync('src/shared/environment.ts', join(root, 'src/shared/environment.ts'))
  writeFileSync(join(cwd, '.env'), 'SPARK_PUBLIC_HOST=workspace.example')
  const run = () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { sparkEnvironment, remoteRelayUrl } from '../src/shared/environment.ts'
      console.log(remoteRelayUrl(sparkEnvironment().studio) ?? 'local')
    `], { cwd, env: {}, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  assert.equal(run(), 'local')
  writeFileSync(join(root, '.env'), 'SPARK_PUBLIC_HOST=relay.example')
  assert.equal(run(), 'https://relay.example')
})

test('environment: explicit file, process precedence and separate server/client settings', t => {
  const file = join(fixture(t), 'staging.env')
  const input = { SPARK_ENV_FILE: file, SPARK_HTTPS_PORT: '8443', HOME: '/home/test' }
  assert.throws(() => sparkEnvironment(input), /SPARK_ENV_FILE/)
  writeFileSync(file, [
    'SPARK_PUBLIC_HOST=192.0.2.1', 'SPARK_HTTPS_PORT=443', 'SPARK_INVITE=fixture',
    'SPARK_ADMIN_TOKEN=retired', "SPARK_ADMIN_PASSWORD=' 管理员@:#密 码 $2026 '",
    'SPARK_DINGTALK_KEY=server-fixture', 'SPARK_API_KEY=api-fixture',
    'SPARK_UPDATE_PUBLIC_KEY=public-fixture', 'SPARK_RELAY_CA_FILE=/local/relay.crt',
    'SPARK_UPDATE_PRIVATE_KEY_FILE=/offline/key', 'SPARK_PERSONA="hello # world"',
    'HOME=/other', 'NODE_OPTIONS=--invalid', 'SPARK_ENV_FILE=/other/file', 'SPARK_ROUTE_TOKEN=ignored',
  ].join('\n'))
  const { relay, studio } = sparkEnvironment(input)
  assert.deepEqual(relay, {
    SPARK_PUBLIC_HOST: '192.0.2.1', SPARK_HTTPS_PORT: '8443', SPARK_ADMIN_PASSWORD: ' 管理员@:#密 码 $2026 ',
    SPARK_DINGTALK_KEY: 'server-fixture',
  })
  const conflict = sparkEnvironment({ ...input, SPARK_ADMIN_PASSWORD: 'fixture' })
  assert.equal(conflict.studio.SPARK_ADMIN_PASSWORD, undefined)
  assert.throws(() => conflict.relay, /旧邀请码/)
  assert.throws(() => sparkEnvironment({ ...input, SPARK_DINGTALK_KEY: 'fixture' }).relay, /旧邀请码/)
  assert.throws(() => sparkEnvironment({ ...input, SPARK_ADMIN_PASSWORD: 'public-fixture' }).relay, /SPARK_ADMIN_PASSWORD/)
  assert.equal(sparkEnvironment({ ...input, SPARK_ADMIN_PASSWORD: '' }).relay.SPARK_ADMIN_PASSWORD, '')
  assert.equal(studio.HOME, input.HOME)
  assert.equal(studio.SPARK_PERSONA, 'hello # world')
  assert.equal(studio.SPARK_API_KEY, 'api-fixture')
  assert.equal(studio.SPARK_UPDATE_PUBLIC_KEY, 'public-fixture')
  assert.equal(studio.SPARK_RELAY_CA_FILE, '/local/relay.crt')
  assert.throws(() => relayAuthority('https://relay.example', 'relative.crt'), /绝对路径/)
  assert.throws(() => relayAuthority('http://127.0.0.1', file), /HTTPS/)
  assert.throws(() => relayAuthority('https://relay.example', file), /CA 证书/)
  for (const key of ['SPARK_INVITE', 'SPARK_ADMIN_TOKEN', 'SPARK_ADMIN_PASSWORD', 'SPARK_DINGTALK_KEY', 'SPARK_UPDATE_PRIVATE_KEY_FILE',
    'NODE_OPTIONS', 'SPARK_ENV_FILE', 'SPARK_ROUTE_TOKEN']) assert.equal(studio[key], undefined)
  assert.equal(remoteRelayUrl(studio), 'https://192.0.2.1:8443')
  assert.equal(remoteRelayUrl(sparkEnvironment({ ...input, SPARK_PUBLIC_HOST: '' }).studio), undefined)
})

test('environment: prefer explicit relay URL and reject ambiguous public endpoints', () => {
  const relay = 'http://127.0.0.1:6667'
  assert.equal(remoteRelayUrl({ SPARK_RELAY_URL: relay, SPARK_PUBLIC_HOST: 'invalid/path' }), relay)
  assert.equal(remoteRelayUrl({ SPARK_PUBLIC_HOST: '2001:db8::1' }), 'https://[2001:db8::1]')
  for (const host of ['https://example.org', 'u@host', 'host:443', 'host/', '127.1', 'a..b', 'host?query']) {
    assert.throws(() => remoteRelayUrl({ SPARK_PUBLIC_HOST: host }), /SPARK_PUBLIC_HOST/)
  }
  for (const port of ['0', '65536', '8443/path']) {
    assert.throws(() => remoteRelayUrl({ SPARK_PUBLIC_HOST: 'relay.example', SPARK_HTTPS_PORT: port }), /SPARK_HTTPS_PORT/)
  }
})
