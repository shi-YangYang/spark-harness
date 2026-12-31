import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { DesktopTarget } from '../shared/desktop-release.ts'
import { invalid } from './channel.ts'
import { verifyWindowsFile, windowsPowerShell } from './windows-signature.ts'

const execute = promisify(execFile)
const bundleName = 'Spark Harness.app'
const system = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' }

export function installation(runtime: string, target: DesktopTarget, local?: string) {
  const mac = target === 'darwin-arm64'
  const app = resolve(runtime, mac ? '../../..' : '../..')
  const resources = mac ? join(app, 'Contents', 'Resources') : join(app, 'resources')
  if (relative(join(resources, 'runtime'), runtime) || (mac ? basename(app) !== bundleName :
    !local || !isAbsolute(local) || relative(join(local, 'SparkHarness'), app))) throw invalid()
  return { app, executable: mac ? join(app, 'Contents', 'MacOS', 'Spark Harness') : join(app, 'Spark Harness.exe') }
}

export async function guardLocation(app: string, personal: (string | undefined)[]) {
  if (relative(app, await realpath(app))) throw invalid()
  for (const path of [app, dirname(app)]) {
    const stat = await lstat(path)
    if (!stat.isDirectory() || !(stat.mode & 0o222)) throw invalid()
    await access(path, constants.W_OK)
  }
  if (process.getuid && (await lstat(app)).uid !== process.getuid()) throw invalid()
  for (const file of personal) {
    if (!file) continue
    // An external link into the bundle loses its data; a link located inside
    // the bundle to an external profile loses its name. Reject both directions.
    for (const candidate of [file, await realpath(file)]) {
      const path = relative(app, candidate)
      if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)) throw invalid()
    }
  }
}

export async function installedVersion(runtime: string, windowsPin?: string) {
  const info = JSON.parse(await readFile(join(runtime, 'package.json'), 'utf8'))
  if (info.name !== 'spark-harness' || info.sparkRuntime !== 'desktop-v1') throw invalid()
  if (windowsPin !== undefined && info.sparkWindowsCertSha256 !== windowsPin) throw invalid()
  return info.version as string
}

async function macTool(name: string, args: string[]) {
  return execute('/usr/bin/' + name, args, { env: system, timeout: 180_000, maxBuffer: 1024 * 1024 })
}

async function verifyMac(app: string, expected: string) {
  const contents = join(app, 'Contents')
  const runtime = join(contents, 'Resources', 'runtime')
  const executable = join(contents, 'MacOS', 'Spark Harness')
  if (!(await lstat(app)).isDirectory() || relative(app, await realpath(app)) ||
    relative(executable, await realpath(executable)) || relative(runtime, await realpath(runtime)) ||
    await installedVersion(runtime) !== expected) throw invalid()
  for (const [key, value] of [
    ['CFBundleIdentifier', 'com.sparkharness.desktop'], ['CFBundleShortVersionString', expected],
    ['CFBundleExecutable', 'Spark Harness'],
  ]) {
    const result = await macTool('plutil', ['-extract', key, 'raw', '-o', '-', join(contents, 'Info.plist')])
    if (result.stdout.trim() !== value) throw invalid()
  }
  // Distribution builds target arm64 directly. Read the Mach-O header rather
  // than requiring Xcode or executing anything from the candidate.
  for (const path of [executable, join(runtime, 'bin', 'node')]) {
    const file = await open(path, 'r')
    try {
      const { buffer } = await file.read(Buffer.alloc(8), 0, 8, 0)
      if (buffer.readUInt32LE(0) !== 0xfeedfacf || buffer.readUInt32LE(4) !== 0x0100000c) throw invalid()
    } finally { await file.close() }
  }
  await macTool('codesign', ['--verify', '--deep', '--strict', app])
  const { stderr } = await macTool('codesign', ['--display', '--verbose=4', app])
  if (/^Signature=adhoc$/m.test(stderr)) return
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(stderr)?.[1]
  if (!team) throw invalid()
  await macTool('codesign', ['--verify', '-R', 'anchor apple generic and certificate leaf[subject.OU] = "' + team + '"', app])
  await execute('/usr/sbin/spctl', ['--assess', '--type', 'execute', app], { env: system, timeout: 60_000 })
  return team
}

async function identity(path: string) {
  const { dev, ino } = await lstat(path, { bigint: true })
  return async (candidate: string) => {
    const current = await lstat(candidate, { bigint: true })
    if (current.dev !== dev || current.ino !== ino || !current.isDirectory()) throw invalid()
  }
}

/** Neither a mount nor the old app is below a recursively deleted parent.
 * A failed or unconfirmed relaunch retains the known-good copy for recovery. */
export async function replaceMac(app: string, installer: string, current: string, version: string,
  beforeSwap: () => Promise<void>, launch: () => Promise<'ready' | 'failed' | 'unknown'>) {
  const original = await identity(app)
  const team = await verifyMac(app, current)
  const work = await mkdtemp(join(dirname(app), '.spark-install-'))
  const volume = join(work, 'volume')
  const next = join(work, bundleName)
  const previous = join(work, 'previous', bundleName)
  try {
    await mkdir(volume)
    await mkdir(dirname(previous))
    await macTool('hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', volume, installer])
    try {
      const source = join(volume, bundleName)
      if (!(await lstat(source)).isDirectory()) throw invalid()
      // Preserve extended attributes, including quarantine. Never re-sign.
      await macTool('ditto', ['--rsrc', '--extattr', '--qtn', source, next])
    } finally { await macTool('hdiutil', ['detach', volume]) }

    const candidate = await identity(next)
    const publisher = await verifyMac(next, version)
    if (team && team !== publisher) throw invalid()
    await beforeSwap()
    await original(app)
    await candidate(next)
    await rename(app, previous)
    try {
      await rename(next, app)
    } catch (error) {
      await rename(previous, app)
      throw error
    }

    const started = await launch()
    if (started === 'unknown') return
    await original(previous)
    if (started === 'failed') {
      await candidate(app)
      await rename(app, next)
      try { await rename(previous, app) }
      catch (error) {
        await rename(next, app)
        throw error
      }
      throw invalid()
    }
    await rm(previous, { recursive: true, force: true }).catch(() => {})
  } finally {
    // The mount point is deliberately non-recursive, even on detach failure.
    await rm(next, { recursive: true, force: true }).catch(() => {})
    for (const path of [volume, dirname(previous), work]) await rmdir(path).catch(() => {})
  }
}

// Paths and versions are passed as data, never interpolated into the command.
// Do not override PowerShell policy, unblock a file, or request elevation.
const inspectLocalWindows = `
$ErrorActionPreference = 'Stop'
$v = [Diagnostics.FileVersionInfo]::GetVersionInfo($env:SPARK_INSTALL_FILE)
if ($v.ProductName -cne 'Spark Harness' -or $v.ProductVersion -cne $env:SPARK_INSTALL_VERSION -or
    $v.FileDescription -cne 'Spark Harness Setup (x64)') { exit 1 }
$old = Get-AuthenticodeSignature -LiteralPath ($env:SPARK_INSTALL_ROOT + '\\Spark Harness.exe')
$new = Get-AuthenticodeSignature -LiteralPath $env:SPARK_INSTALL_FILE
if ($old.Status -eq 'NotSigned' -and $new.Status -eq 'NotSigned') { exit 0 }
if ($new.Status -ne 'Valid') { exit 1 }
if ($old.Status -ne 'NotSigned' -and ($old.Status -ne 'Valid' -or
    $old.SignerCertificate.Subject -cne $new.SignerCertificate.Subject)) { exit 1 }
`

export async function replaceWindows(app: string, installer: string, current: string, version: string,
  beforeInstall: () => Promise<void>, launch: () => Promise<'ready' | 'failed' | 'unknown'>, pin: string | undefined) {
  const { executable, env: system } = windowsPowerShell()
  const env = {
    ...system, SPARK_HOME: process.env.SPARK_HOME,
    SPARK_INSTALL_FILE: installer, SPARK_INSTALL_VERSION: version, SPARK_INSTALL_ROOT: app, SPARK_INSTALL_BASE: current,
  }
  const desktop = join(app, 'Spark Harness.exe')
  if (pin !== undefined) {
    // The old runtime was authenticated at launch. Never source a trust
    // decision from the downloaded installer, the relay or the user's .env.
    await verifyWindowsFile(desktop, current, false, pin)
    await verifyWindowsFile(installer, version, true, pin)
  } else {
    // Only local development builds lack a release pin.
    await execute(executable, ['-NoProfile', '-NonInteractive', '-Command', inspectLocalWindows],
      { env, timeout: 60_000, windowsHide: true })
  }
  await beforeInstall()
  // NSIS owns its mutex, registered current-user path, file locks, staging
  // and rollback. Never time out and kill it in the middle of its transaction.
  const dir = dirname(installer)
  const installed = join(dir, 'installed')
  let finished = false
  const setup = execute(installer, ['/S'], { env, windowsHide: true })
    .then(() => true, () => false).finally(() => { finished = true })
  // The installer gets no credentials or relaunch arguments. Exchange only
  // fixed state flags inside this operation's private directory.
  while (!finished) {
    if (await lstat(installed).then(stat => stat.isFile(), () => false)) break
    await delay(150)
  }
  if (finished) throw invalid()
  // A missing/changed pin or altered installed app must send the failure
  // receipt to NSIS so it restores the existing installation before relaunch.
  const actual = await installedVersion(join(app, 'resources', 'runtime'), pin).catch(() => undefined)
  const ready = actual === version && (pin === undefined ||
    await verifyWindowsFile(desktop, version, false, pin).then(() => true, () => false))
  const started = ready ? await launch() : 'failed'
  const reply = join(dir, started === 'ready' ? 'accepted' : started)
  await writeFile(reply, '', { flag: 'wx' })
  const ok = await setup
  await unlink(installed).catch(() => {})
  await unlink(reply).catch(() => {})
  if (!ok || started === 'failed') throw invalid()
}
