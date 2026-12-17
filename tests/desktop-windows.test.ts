import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'
import sharp from 'sharp'

test('Windows desktop caches a branded CLI runtime and keeps the Electron source intact', async t => {
  const root = mkdtempSync(join(tmpdir(), 'spark-windows-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const logo = readFileSync('web/public/spark.png')
  mkdirSync(join(root, 'dist/web'), { recursive: true })
  writeFileSync(join(root, 'dist/web/spark.png'), logo)

  // Only a resource table, no runnable code or Windows host required.
  const stock = join(root, 'stock')
  const executable = join(stock, 'electron.exe')
  mkdirSync(join(stock, 'resources'), { recursive: true })
  writeFileSync(join(stock, 'version'), '44.8.0')
  writeFileSync(join(stock, 'resources/default_app.asar'), 'cli')
  writeFileSync(join(stock, 'resources/app.asar'), 'not a CLI entry')
  const shell = NtExecutable.createEmpty(false, false)
  const resources = NtExecutableResource.from(shell)
  const locale = { lang: 1033, codepage: 1200 }
  const info = Resource.VersionInfo.createEmpty()
  info.setStringValues(locale, { ProductName: 'Electron', FileDescription: 'Electron' })
  info.outputToResourceEntries(resources.entries)
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 1, 1033, [new Data.RawIconItem(logo, 256, 256, 32)])
  resources.outputResource(shell)
  const original = Buffer.from(shell.generate())
  writeFileSync(executable, original)

  const { localWindowsElectron } = await import(new URL('../scripts/workbench/windows-local.mjs', import.meta.url).href)
  const prepare = () => localWindowsElectron(root, executable, t.signal)
  const path = await prepare()
  assert.equal(basename(path), 'Spark Harness.exe')
  assert.equal(readFileSync(join(dirname(path), 'resources/default_app.asar'), 'utf8'), 'cli')
  assert.equal(existsSync(join(dirname(path), 'resources/app.asar')), false)
  assert.equal(existsSync(join(dirname(path), 'electron.exe')), false)
  const { entries } = NtExecutableResource.from(NtExecutable.from(readFileSync(path)))
  const metadata = Resource.VersionInfo.fromEntries(entries)[0].getStringValues(locale)
  assert.equal(metadata.ProductName, 'Spark Harness')
  assert.equal(metadata.FileDescription, 'Spark Harness')
  const [group] = Resource.IconGroupEntry.fromEntries(entries)
  assert.deepEqual(group.icons.map(icon => icon.width || 256), [16, 24, 32, 48, 64, 128, 256])
  const frame = group.getIconItemsFromEntries(entries)[6]
  assert.ok(frame.isRaw())
  const pixels = await sharp(Buffer.from(frame.bin)).ensureAlpha().raw().toBuffer()
  assert.equal(pixels[3], 0)
  assert.equal(pixels[(35 * 256 + 128) * 4 + 3], 255) // solid tile above the flame
  const first = statSync(path)
  assert.equal(await prepare(), path)
  assert.equal(statSync(path).ino, first.ino)
  assert.deepEqual(readFileSync(executable), original)
})

test('Windows desktop selects the default CLI loader even when the branded EXE reports packaged', () => {
  const require = createRequire(import.meta.url)
  const main = readFileSync('scripts/workbench/desktop/main.cjs', 'utf8')
  const launches: string[] = []
  const switches: string[] = []
  const commandLine = { getSwitchValue: () => 'local', removeSwitch: (id: string) => switches.push(id) }
  for (const defaultApp of [true, undefined]) {
    runInNewContext(main, {
      __dirname: 'desktop', process: { platform: 'win32', defaultApp, env: {} },
      require(id: string) {
        if (id === 'electron') return { app: { isPackaged: true, commandLine } }
        if (id === './packaged.cjs') return { packagedDesktop: () => ({ profile: 'installed' }) }
        if (id === './desktop.cjs') return {
          launchDesktop({ profile, local }: { profile: string; local?: boolean }) {
            assert.equal(!!local, profile === 'local')
            launches.push(profile)
          },
        }
        return require(id)
      },
    })
  }
  assert.deepEqual(launches, ['local', 'installed'])
  assert.deepEqual(switches, ['remote-debugging-port', 'remote-debugging-pipe'])
})
