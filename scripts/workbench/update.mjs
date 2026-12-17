import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { publisherEnvironment } from '../../src/shared/environment.ts'
import {
  compareVersions, manifestBytes, releaseNotes, releaseWebFiles, verifyRelease,
} from '../../src/shared/release.ts'
import { runtimeFingerprint } from '../../src/updates/runtime.ts'
import { directory, readSource } from './publish.mjs'

const publicValue = key => key.export({ type: 'spki', format: 'der' }).toString('base64')
const exists = path => lstatSync(path, { throwIfNoEntry: false })

function requireExternal(file) {
  const path = relative(process.cwd(), file)
  if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)) throw new Error('请将发行私钥保存在项目目录之外')
}

function generate(file, publicKey) {
  if (exists(file)) throw new Error('发行私钥文件已存在，不会覆盖')
  if (publicKey) throw new Error('已配置 SPARK_UPDATE_PUBLIC_KEY，请使用独立的发行配置生成新密钥')
  requireExternal(file)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  requireExternal(realpathSync(dirname(file)))
  const keys = generateKeyPairSync('ed25519')
  writeFileSync(file, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 })
  console.log('发行私钥文件（仅发行机保管）：' + file)
  console.log('SPARK_UPDATE_PUBLIC_KEY=' + publicValue(keys.publicKey))
}

function readKey(file) {
  const stat = exists(file)
  if (!stat) throw new Error('找不到发行私钥，请配置 SPARK_UPDATE_PRIVATE_KEY_FILE 或先运行 npm run update:keys')
  requireExternal(realpathSync(file))
  if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' && (stat.mode & 0o077))) {
    throw new Error('发行私钥必须是独立的普通文件，仅限本人读取（chmod 600）')
  }
  try {
    const pem = readFileSync(file, 'utf8')
    const key = createPrivateKey(pem)
    if (key.asymmetricKeyType === 'ed25519' && pem.startsWith('-----BEGIN PRIVATE KEY-----')) return key
  } catch { /* Never echo key data. */ }
  throw new Error('无法读取发行私钥，请检查 Ed25519 PKCS8 PEM 文件')
}

function signingKey(file, publicKey) {
  const key = readKey(file)
  const actual = publicValue(createPublicKey(key))
  if (publicKey && publicKey !== actual) throw new Error('发行私钥与 SPARK_UPDATE_PUBLIC_KEY 不匹配')
  return { key, actual }
}

function releasePayload() {
  const files = readdirSync('dist/src', { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => relative('.', join(entry.parentPath, entry.name)).split(sep).join('/')).sort()
  const records = [...files, ...releaseWebFiles].map(path => path + '\t' + readSource(path).toString('base64'))
  return gzipSync(records.join('\n'))
}

function argumentsForPack(args) {
  let values
  try {
    values = parseArgs({ args, options: { version: { type: 'string' }, notes: { type: 'string' } } }).values
  } catch { throw new Error('用法：npm run update:pack -- --version X.Y.Z --notes "说明"') }
  const { version, notes } = values
  const project = JSON.parse(readSource('package.json'))
  if (compareVersions(version, project.version) < 0) throw new Error('版本号不能低于项目版本 ' + project.version)
  if (!releaseNotes.safeParse(notes).success) throw new Error('请用 --notes 提供 1 至 2048 字的版本说明，首尾不要留空')
  return { version, notes }
}

async function pack(args, file, publicKey) {
  const { version, notes } = argumentsForPack(args)
  const { key, actual } = signingKey(file, publicKey)
  const out = 'dist/releases/spark-harness-' + version + '.spark'
  const collision = '发行包已存在，请更改版本号或先移走旧包：' + out
  if (directory('dist') && directory('dist/releases') && exists(out)) throw new Error(collision)

  const { prepareWorkbench } = await import('./build.mjs')
  await prepareWorkbench({ production: true })
  const payload = releasePayload()
  const metadata = {
    format: 1, app: 'spark-harness', version, notes, runtime: runtimeFingerprint(process.cwd()),
    size: payload.length, sha256: createHash('sha256').update(payload).digest('hex'),
  }
  const signature = sign(null, manifestBytes(metadata), key).toString('base64')
  const bytes = Buffer.concat([manifestBytes({ ...metadata, signature }), Buffer.from('\n'), payload])
  verifyRelease(bytes, actual)
  if (!directory('dist/releases')) mkdirSync('dist/releases')
  try { writeFileSync(out, bytes, { flag: 'wx' }) }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error(collision)
    throw error
  }
  console.log('已签名并验证：' + resolve(out))
}

try {
  const [action, ...args] = process.argv.slice(2)
  const env = publisherEnvironment()
  const file = env.SPARK_UPDATE_PRIVATE_KEY_FILE || join(homedir(), '.spark-harness-signing/ed25519.pem')
  if (!isAbsolute(file)) throw new Error('请将 SPARK_UPDATE_PRIVATE_KEY_FILE 设为项目外的绝对路径')
  if (action === 'keys' && !args.length) generate(file, env.SPARK_UPDATE_PUBLIC_KEY)
  else if (action === 'pack') await pack(args, file, env.SPARK_UPDATE_PUBLIC_KEY)
  else if (action === 'desktop') {
    const { packDesktop } = await import('./desktop-update.mjs')
    await packDesktop(args, () => signingKey(file, env.SPARK_UPDATE_PUBLIC_KEY))
  } else throw new Error('请使用 npm run update:keys、npm run update:pack 或 npm run update:desktop')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
