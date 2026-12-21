import { createHash, sign } from 'node:crypto'
import { createWriteStream, lstatSync, mkdirSync } from 'node:fs'
import { link, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import {
  desktopManifestBytes, desktopTargets, installerName, openInstaller, verifyDesktopInstaller,
  verifyDesktopManifest,
} from '../../src/shared/desktop-release.ts'
import { releaseNotes } from '../../src/shared/release.ts'
import { releaseVersion } from '../release-version.mjs'
import { directory, readSource } from './publish.mjs'

function options(args) {
  let values
  const usage = '用法：npm run update:desktop -- --target darwin-arm64|win32-x64 --notes "说明" [--version X.Y.Z]'
  try {
    values = parseArgs({ args, options: { target: { type: 'string' }, notes: { type: 'string' }, version: { type: 'string' } } }).values
  } catch { throw new Error(usage) }
  if (!desktopTargets.includes(values.target) || !releaseNotes.safeParse(values.notes).success) throw new Error(usage)
  const project = JSON.parse(readSource('package.json'))
  if (project.name !== 'spark-harness') throw new Error('请检查项目名称')
  const { version } = releaseVersion(project, process.env, values)
  return { ...values, version }
}

function checksum(path, name) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256) throw new Error('安装包校验文件无效')
  const line = readSource(path).toString('utf8')
  const hash = line.slice(0, 64)
  if (!/^[0-9a-f]{64}$/.test(hash) || line !== hash + '  ' + name + '\n') throw new Error('安装包校验文件与版本或平台不符')
  return hash
}

// The single-target publisher and the combined release use the same verified
// descriptor. Recheck the bytes while copying, without reopening a path.
export async function signedInstaller({ target, version, notes }, signingKey) {
  const name = installerName(version, target)
  const source = join('dist/installers', name)
  if (!directory('dist') || !directory('dist/installers')) throw new Error('请先构建 ' + source)
  const sha256 = checksum(source + '.sha256', name)
  const installer = await openInstaller(source)
  try {
    const { size } = await installer.stat()
    const metadata = { format: 2, app: 'spark-harness', kind: 'desktop', target, version, notes, size, sha256 }
    await verifyDesktopInstaller(installer, metadata)
    const { key, actual } = signingKey()
    const signature = sign(null, desktopManifestBytes(metadata), key).toString('base64')
    const manifest = verifyDesktopManifest({ ...metadata, signature }, actual, target)

    async function *contents() {
      const hash = createHash('sha256')
      for await (const chunk of installer.createReadStream({ start: 0, end: size - 1, autoClose: false })) {
        hash.update(chunk)
        yield chunk
      }
      if (hash.digest('hex') !== sha256) throw new Error('签名期间安装包已更改')
    }
    return { manifest, contents, close: () => installer.close() }
  } catch (error) {
    await installer.close()
    throw error
  }
}

export async function packDesktop(args, signingKey) {
  const release = options(args)
  const { target, version } = release
  const out = 'dist/releases/spark-harness-' + version + '-' + target + '.spark'
  const collision = '发行包已存在，请更改版本号或先移走旧包：' + out
  if (directory('dist/releases') && lstatSync(out, { throwIfNoEntry: false })) throw new Error(collision)
  const installer = await signedInstaller(release, signingKey)
  try {
    async function *envelope() {
      yield desktopManifestBytes(installer.manifest)
      yield Buffer.from('\n')
      yield* installer.contents()
    }
    if (!directory('dist/releases')) mkdirSync('dist/releases')
    const stage = await mkdtemp('dist/releases/.desktop-')
    const path = join(stage, 'signed.spark')
    try {
      await pipeline(envelope(), createWriteStream(path, { flags: 'wx', flush: true }))
      await link(path, out)
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error(collision)
      throw error
    } finally { await rm(stage, { recursive: true, force: true }) }
    console.log('已签名并验证：' + resolve(out))
  } finally { await installer.close() }
}
