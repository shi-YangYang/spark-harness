import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { desktopRuntime } from './desktop-runtime.ts'
import { releaseFixture } from './release-fixture.ts'

const { installerManifest } = await import(new URL('../scripts/workbench/distribution-runtime.mjs', import.meta.url).href)

test('installed service uses only the bundled entry and private IPC, including cancellation during startup',
  { timeout: 30_000 }, async t => {
    const resources = realpathSync(mkdtempSync(join(tmpdir(), 'spark desktop ')))
    t.after(() => rmSync(resources, { recursive: true, force: true }))
    const { root, shell, stage, entry, project } = desktopRuntime(resources)
    const team = 'https://192.0.2.10'
    const { publicKey } = releaseFixture()
    const override = releaseFixture().publicKey
    const manifest = installerManifest(project, {
      GITHUB_ACTIONS: 'true', SPARK_INSTALLER_RELAY_URL: team, SPARK_INSTALLER_UPDATE_PUBLIC_KEY: publicKey,
    })
    writeFileSync(join(root, 'package.json'), JSON.stringify(manifest))
    const home = join(resources, 'user data')
    const src = join(root, 'dist/src')
    for (const dir of [home, ...['shared', 'studio', 'relay'].map(dir => join(src, dir))]) {
      mkdirSync(dir, { recursive: true })
    }
    const node = join(root, 'bin', process.platform === 'win32' ? 'node.exe' : 'node')
    copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE)
    for (const file of ['main.js', 'kernel.js', 'kernel-contract.js', 'shared/environment.js']) {
      copyFileSync(join('dist/src', file), join(src, file))
    }
    // Keep the real production launcher, but replace the two servers at their
    // boundaries. Neither a graphical session nor a machine profile is needed.
    writeFileSync(join(src, 'relay/index.js'), `
      export function createRelay() { throw new Error('unexpected relay') }
      export const createDevelopmentRelay = createRelay
    `)
    writeFileSync(join(src, 'studio/entry.js'), `
      import { writeFileSync } from 'node:fs'
      export async function startDesktopStudio({ home, env, relay, port, signal }) {
        if (process.cwd() !== home || env.SPARK_HOME !== home || port !== 0 ||
          process.env.SPARK_ADMIN_PASSWORD || process.env.SPARK_ADMIN_TOKEN || env.SPARK_ADMIN_PASSWORD || env.SPARK_ADMIN_TOKEN ||
          process.env.SPARK_UPDATE_PRIVATE_KEY_FILE || process.env.NODE_PATH || process.env.ELECTRON_RUN_AS_NODE ||
          process.env.NODE_EXTRA_CA_CERTS || env.SPARK_RELAY_CA_FILE !== home + '.crt') {
          throw new Error('untrusted configuration')
        }
        writeFileSync('connected', relay)
        writeFileSync('trusted', env.SPARK_UPDATE_PUBLIC_KEY)
        writeFileSync('started', env.SPARK_MODEL)
        if (env.SPARK_MODEL === 'pending') {
          await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
        }
        const end = Promise.withResolvers()
        return {
          url: 'http://127.0.0.1:43210/?token=fixture', stopped: end.promise,
          async close() { writeFileSync('closed', env.SPARK_MODEL); end.resolve() },
        }
      }
    `)
    const settings = 'SPARK_HOME=wrong\nSPARK_RELAY_URL=http://127.0.0.1:1\nSPARK_PORT=invalid\n'
    writeFileSync(join(root, '.env'), 'SPARK_PORT=invalid')
    await stage()
    const { packagedDesktop } = createRequire(import.meta.url)(join(shell, 'packaged.cjs'))
    const input = { HOME: home, USERPROFILE: home, SPARK_HOME: home, SPARK_PORT: '0', SystemRoot: process.env.SystemRoot,
      SPARK_RELAY_CA_FILE: home + '.crt' }
    const direct = spawnSync(node, [join(src, 'main.js')], { env: input, cwd: home, windowsHide: true, timeout: 5000 })
    assert.equal(direct.status, 1)
    assert.equal(existsSync(join(home, 'started')), false)
    assert.throws(() => packagedDesktop(resources, { SPARK_HOME: 'relative' }))

    // Fresh installs and unrelated settings use the bundled origin. A member's
    // explicit host or full relay URL must still take precedence.
    for (const [config, expected, key] of [
      [undefined, team, publicKey],
      ['SPARK_HTTPS_PORT=8443', team, publicKey],
      ['SPARK_UPDATE_PUBLIC_KEY=' + override, team, override],
      ['SPARK_PUBLIC_HOST=other.example\nSPARK_HTTPS_PORT=8443', 'https://other.example:8443', publicKey],
    ] as const) {
      if (config) writeFileSync(join(home, '.env'), config)
      const app = packagedDesktop(resources, { ...input, SPARK_MODEL: 'setup' })
      const controller = new AbortController()
      try {
        await app.start({ signal: controller.signal, fail: () => controller.abort() })
        assert.equal(readFileSync(join(home, 'connected'), 'utf8'), expected)
        assert.equal(readFileSync(join(home, 'trusted'), 'utf8'), key)
      } finally {
        controller.abort()
        await app.stop()
      }
    }

    writeFileSync(join(home, '.env'), settings + 'SPARK_MODEL=local')
    const desktop = packagedDesktop(resources, {
      ...input, NODE_OPTIONS: '--invalid', NODE_PATH: home, NODE_EXTRA_CA_CERTS: home + '.ignored',
      SPARK_UPDATE_PRIVATE_KEY_FILE: 'ignored', ELECTRON_RUN_AS_NODE: '1',
      SPARK_ADMIN_PASSWORD: 'private-test-admin', SPARK_ADMIN_TOKEN: 'retired',
    })
    const first = new AbortController()
    assert.equal(desktop.profile, join(home, 'desktop'))
    assert.equal(desktop.icon, join(root, 'dist/web/spark.png'))
    try {
      const login = await desktop.start({ signal: first.signal, fail: () => first.abort() })
      assert.equal(login, 'http://127.0.0.1:43210/?token=fixture')
      assert.throws(() => desktop.start({ signal: first.signal }))
      assert.equal(readFileSync(join(home, 'started'), 'utf8'), 'local')
      assert.equal(readFileSync(join(home, 'connected'), 'utf8'), 'http://127.0.0.1:1')
    } finally {
      first.abort()
      await desktop.stop()
    }
    assert.equal(readFileSync(join(home, 'closed'), 'utf8'), 'local')

    const file = join(home, 'explicit.env')
    writeFileSync(file, settings + 'SPARK_MODEL=pending')
    const next = packagedDesktop(resources, { ...input, SPARK_ENV_FILE: file })
    const second = new AbortController()
    const pending = assert.rejects(next.start({ signal: second.signal, fail: () => second.abort() }), /已停止/)
    try {
      await t.waitFor(() => assert.equal(readFileSync(join(home, 'started'), 'utf8'), 'pending'), { timeout: 5000 })
      assert.equal(readFileSync(join(home, 'connected'), 'utf8'), 'http://127.0.0.1:1')
    } finally {
      second.abort()
      await next.stop()
    }
    await pending

    rmSync(join(home, 'started'))
    function blocked() {
      const desktop = packagedDesktop(resources, input)
      assert.throws(() => desktop.start({ signal: new AbortController().signal }), (error: Error) => {
        assert.match(error.message, /重新安装/)
        assert.ok(!error.message.includes(resources))
        return true
      })
      assert.equal(existsSync(join(home, 'started')), false)
    }
    for (const file of [
      'kernel.json', entry, 'package.json', 'package-lock.json',
      'dist/src/main.js', 'dist/src/studio/entry.js', 'dist/web/client.js', 'dist/admin/admin.js',
    ]) {
      const path = join(root, file)
      const bytes = readFileSync(path)
      writeFileSync(path, '\n', { flag: 'a' })
      blocked()
      writeFileSync(path, bytes)
    }
    const linked = join(root, 'node_modules')
    const saved = join(resources, 'original')
    renameSync(linked, saved)
    symlinkSync(saved, linked, 'junction')
    blocked()
    rmSync(linked)
    renameSync(saved, linked)
    const seal = join(shell, 'integrity.json')
    renameSync(seal, saved)
    blocked()
    renameSync(saved, seal)
    rmSync(node)
    blocked()
    mkdirSync(node)
    blocked()
  })
