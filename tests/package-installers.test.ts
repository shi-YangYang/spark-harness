import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { desktopRuntime } from './desktop-runtime.ts'
import { releaseFixture } from './release-fixture.ts'

const scripts = new URL('../scripts/workbench/', import.meta.url)
const { installerConfig, installerManifest } = await import(new URL('distribution-runtime.mjs', scripts).href)
const { installerInventory } = await import(new URL('distribution-windows.mjs', scripts).href)

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spark installers ')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('local repository settings, offline inputs and Actions produce the same team manifest', () => {
  const { publicKey } = releaseFixture()
  const project = JSON.parse(readFileSync('package.json', 'utf8'))
  const team = { SPARK_INSTALLER_RELAY_URL: 'https://relay.example/', SPARK_INSTALLER_UPDATE_PUBLIC_KEY: publicKey }
  const ignored = { SPARK_RELAY_URL: 'https://other.example', SPARK_UPDATE_PUBLIC_KEY: 'ignored' }
  const calls: string[][] = []
  const gh = (command: string, args: string[]) => {
    calls.push([command, ...args])
    return JSON.stringify({ value: team[args[2] as keyof typeof team] })
  }
  const manifest = (env: object) => installerManifest(project, installerConfig(env, gh))
  const local = manifest(ignored)
  assert.deepEqual(calls, [
    ['gh', 'variable', 'get', 'SPARK_INSTALLER_RELAY_URL', '--json', 'value'],
    ['gh', 'variable', 'get', 'SPARK_INSTALLER_UPDATE_PUBLIC_KEY', '--json', 'value'],
  ])
  assert.equal(local.sparkRelayUrl, 'https://relay.example')
  assert.equal(local.sparkUpdatePublicKey, publicKey)
  assert.equal(local.version, project.version)
  assert.deepEqual(local.dsh, project.dsh)
  for (const mode of [{}, { GITHUB_ACTIONS: 'true' }]) {
    assert.deepEqual(manifest({ ...mode, ...team, ...ignored }), local)
    assert.throws(() => manifest({ ...mode, SPARK_INSTALLER_RELAY_URL: team.SPARK_INSTALLER_RELAY_URL }),
      /SPARK_INSTALLER_UPDATE_PUBLIC_KEY/)
    assert.throws(() => manifest({ ...mode, SPARK_INSTALLER_UPDATE_PUBLIC_KEY: publicKey }), /SPARK_INSTALLER_RELAY_URL/)
    assert.throws(() => manifest({ ...mode, SPARK_INSTALLER_RELAY_URL: '' }), /SPARK_INSTALLER_RELAY_URL/)
  }
  assert.throws(() => manifest({ GITHUB_ACTIONS: 'true' }), /SPARK_INSTALLER_RELAY_URL/)
  assert.equal(calls.length, 2)
})

test('local configuration never leaks CLI failures or accepts missing repository variables', () => {
  for (const output of ['private-fixture', '{}', '{"value":""}', '{"value":null}', undefined]) {
    const gh = (_command: string, args: string[]) => {
      if (args[2] === 'SPARK_INSTALLER_RELAY_URL') return '{"value":"https://relay.example"}'
      if (output === undefined) throw new Error('private-fixture')
      return output
    }
    assert.throws(() => installerConfig({}, gh), (error: Error) => {
      assert.match(error.message, /SPARK_INSTALLER_UPDATE_PUBLIC_KEY/)
      assert.doesNotMatch(error.message, /private-fixture|relay\.example/)
      return true
    })
  }
})

test('only dedicated installer variables can supply the required HTTPS relay and Ed25519 public key', () => {
  const project = { name: 'spark-harness', sparkRelayUrl: 'https://ignored.example' }
  const local = { SPARK_PUBLIC_HOST: 'ignored.example', SPARK_RELAY_URL: 'https://ignored.example' }
  assert.throws(() => installerManifest(project, local), /SPARK_INSTALLER_RELAY_URL/)
  const { publicKey } = releaseFixture()
  const team = { SPARK_INSTALLER_RELAY_URL: 'https://192.0.2.10:443/', SPARK_INSTALLER_UPDATE_PUBLIC_KEY: publicKey }
  assert.equal(installerManifest(project, team).sparkRelayUrl, 'https://192.0.2.10')
  for (const [value, expected] of [
    ['https://[2001:db8::5]:8443/', 'https://[2001:db8::5]:8443'],
    ['https://Relay.Example:443', 'https://relay.example'],
    ['https://例子.测试', 'https://xn--fsqu00a.xn--0zwm56d'],
  ]) {
    assert.equal(installerManifest(project, { ...team, SPARK_INSTALLER_RELAY_URL: value }).sparkRelayUrl, expected)
  }
  assert.throws(() => installerManifest({ ...project, sparkUpdatePublicKey: publicKey }, {
    SPARK_INSTALLER_RELAY_URL: team.SPARK_INSTALLER_RELAY_URL, SPARK_UPDATE_PUBLIC_KEY: publicKey,
  }), /SPARK_INSTALLER_UPDATE_PUBLIC_KEY/)
  const actions = {
    GITHUB_ACTIONS: 'true', ...local, SPARK_ADMIN_PASSWORD: 'not-for-the-client',
    SPARK_INSTALLER_UPDATE_PUBLIC_KEY: publicKey, SPARK_UPDATE_PRIVATE_KEY: 'never-ship-this',
  }
  for (const value of [undefined, '', 'bad-key', publicKey + ' ']) {
    assert.throws(() => installerManifest(project, { ...actions, ...team, SPARK_INSTALLER_UPDATE_PUBLIC_KEY: value }),
      /SPARK_INSTALLER_UPDATE_PUBLIC_KEY/)
  }
  assert.deepEqual(JSON.parse(JSON.stringify(installerManifest(project, { ...actions, ...team }))), {
    name: project.name, sparkRuntime: 'desktop-v1', sparkRelayUrl: 'https://192.0.2.10', sparkUpdatePublicKey: publicKey,
  })
  for (const value of [
    undefined, '', ' ', 'bad', 'http://relay.example', 'https://user:secret@relay.example',
    'https://relay.example/secret', 'https://relay.example?secret', 'https://relay.example#secret',
    'https://relay.example:0', 'https://relay.example:65536', 'https://relay.example:',
    'https://010.1.1.1', 'https://192.1', 'https://0xc0000201',
    'https://.', 'https://relay..example', 'https://-relay.example', 'https://relay-.example',
    'https://' + 'a'.repeat(64) + '.example', 'https://' + ('a'.repeat(63) + '.').repeat(3) + 'b'.repeat(63),
  ]) {
    assert.throws(() => installerManifest(project, { ...actions, SPARK_INSTALLER_RELAY_URL: value }), (error: Error) => {
      assert.match(error.message, /SPARK_INSTALLER_RELAY_URL/)
      assert.doesNotMatch(error.message, /secret|relay\.example/)
      return true
    })
  }
})

test('the shell binds the target Node and runtime to two independent hashes without copying sources', async t => {
  const { root, shell: dir, project, stage } = desktopRuntime(fixture(t), 'win32')
  await stage()
  assert.deepEqual(readdirSync(dir).sort(), [
    'access.cjs', 'desktop.cjs', 'geometry.cjs', 'integrity.cjs', 'integrity.json',
    'main.cjs', 'menu.cjs', 'package.json', 'packaged.cjs',
    'preload.cjs', 'renderer.cjs', 'upgrade.cjs', 'workbench.cjs',
  ])
  const integrity = JSON.parse(readFileSync(join(dir, 'integrity.json'), 'utf8'))
  assert.deepEqual(Object.keys(integrity).sort(), ['code', 'kernel'])
  assert.equal(integrity.kernel, createHash('sha256').update(readFileSync(join(root, 'kernel.json'))).digest('hex'))
  assert.match(integrity.code, /^[a-f0-9]{64}$/)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')), {
    name: project.name, version: project.version, license: project.license, main: 'main.cjs',
  })
})

test('shell staging rejects unsafe kernel paths and invalid file hashes before publishing', async t => {
  const { root, entry, stage, hash } = desktopRuntime(fixture(t))
  const kernel = JSON.parse(readFileSync(join(root, 'kernel.json'), 'utf8'))
  writeFileSync(join(root, 'kernel.json'), JSON.stringify({ ...kernel, dsh: '0.3.0-rc.1' }))
  await assert.rejects(stage(), /内核版本/)
  for (const file of ['node_modules/../' + entry, 'node_modules//example/data.json', entry]) {
    const files = { [file]: file === entry ? '0'.repeat(64) : hash }
    writeFileSync(join(root, 'kernel.json'), JSON.stringify({ ...kernel, files }))
    await assert.rejects(stage(), /重新安装/)
  }
})

test('Windows cleanup visits only enumerated paths, children before parents, and refuses linked trees', t => {
  const root = fixture(t)
  const payload = join(root, 'payload')
  mkdirSync(join(payload, 'resources/runtime'), { recursive: true })
  writeFileSync(join(payload, 'resources/runtime/a$5.js'), '')
  const { checks, cleanup } = installerInventory(payload)
  assert.ok(checks.includes('StrCpy $0 "$Tree\\resources\\runtime"'))
  assert.deepEqual(cleanup.split('\n'), [
    'Delete "$Tree\\resources\\runtime\\a$$5.js"', 'RMDir "$Tree\\resources\\runtime"', 'RMDir "$Tree\\resources"',
  ])
  symlinkSync(root, join(payload, 'linked'), 'junction')
  assert.throws(() => installerInventory(payload), /不允许链接/)
})

test('installer publication emits only the installer, forwards its digest and preserves old releases', t => {
  const root = fixture(t)
  const installers = join(root, 'dist/installers')
  mkdirSync(installers, { recursive: true })
  writeFileSync(join(installers, 'old.dmg'), 'old')
  writeFileSync(join(installers, 'old.dmg.sha256'), 'legacy')
  const output = join(root, 'output')
  const publish = (file: string, ...args: string[]) => spawnSync(process.execPath, ['--input-type=module', '-e',
    'import { publishInstaller } from ' + JSON.stringify(new URL('dist.mjs', scripts).href)
      + '; await publishInstaller(process.argv[1], process.argv[2])', file, ...args,
  ], { cwd: root, encoding: 'utf8', env: { GITHUB_OUTPUT: output } })
  writeFileSync(join(root, 'current.exe'), '')
  assert.match(publish('current.exe').stderr, /非空普通文件/)
  writeFileSync(join(root, 'current.exe'), 'current')
  assert.match(publish('current.exe', '0'.repeat(64)).stderr, /签名成品不符/)
  const result = publish('current.exe')
  assert.equal(result.status, 0, result.stderr)
  const expected = createHash('sha256').update('current').digest('hex')
  assert.equal(readFileSync(output, 'utf8'), 'installer_sha256=' + expected + '\n')
  assert.deepEqual(readdirSync(installers).sort(), ['current.exe', 'old.dmg', 'old.dmg.sha256'])
  assert.equal(readFileSync(join(installers, 'old.dmg.sha256'), 'utf8'), 'legacy')
  writeFileSync(join(root, 'current.exe'), 'changed')
  assert.match(publish('current.exe').stderr, /发行文件已存在/)
  assert.equal(readFileSync(join(installers, 'current.exe'), 'utf8'), 'current')
  assert.equal(readFileSync(join(installers, 'old.dmg'), 'utf8'), 'old')
  rmSync(installers, { recursive: true })
  symlinkSync(root, installers, 'junction')
  assert.match(publish('current.exe').stderr, /real directory/)
})
