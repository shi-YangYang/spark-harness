import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { publisherEnvironment } from '../../src/shared/environment.ts'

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

try {
  const [action, ...args] = process.argv.slice(2)
  const env = publisherEnvironment()
  const file = env.SPARK_UPDATE_PRIVATE_KEY_FILE || join(homedir(), '.spark-harness-signing/ed25519.pem')
  if (!isAbsolute(file)) throw new Error('请将 SPARK_UPDATE_PRIVATE_KEY_FILE 设为项目外的绝对路径')
  if (action === 'keys' && !args.length) generate(file, env.SPARK_UPDATE_PUBLIC_KEY)
  else if (action === 'desktop') {
    const { packDesktop } = await import('./desktop-update.mjs')
    await packDesktop(args, () => signingKey(file, env.SPARK_UPDATE_PUBLIC_KEY))
  } else throw new Error('请使用 npm run update:keys 或 npm run update:desktop')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
