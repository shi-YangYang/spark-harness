import { build } from 'esbuild'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { wechatRevision } from '../../src/updates/runtime.ts'
import { directory, publish, readSource } from './publish.mjs'

const vendor = 'vendor/wx-bridge'
const repository = 'https://github.com/shi-YangYang/wx-bridge.git'
const resources = [
  'native-core/crates/wechat-core/src/data/mainland_china.bin',
  'native-core/crates/wechat-profile/src/data/classified_accounts.bin',
  'native-core/crates/wechat-profile/src/data/gh_exclusions.bin',
]
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

// Fetch a commit into an empty repository. A local Git source supplies objects
// only: never use its worktree, its ignored data directories or an installed wx.
function checkout(source) {
  const local = process.env.SPARK_WECHAT_SOURCE
  if (local && !directory(local)) throw new Error('SPARK_WECHAT_SOURCE 必须指向本地 Git 仓库')
  const { PATH, SystemRoot } = process.env
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], {
    cwd: source, encoding: 'utf8',
    env: { PATH, SystemRoot, HOME: source, USERPROFILE: source, TEMP: source, TMP: source, GIT_TERMINAL_PROMPT: '0' },
  })
  git('init', '--quiet')
  git('fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--depth=1', local ? resolve(local) : repository, wechatRevision)
  if (git('rev-parse', '--verify', 'FETCH_HEAD^{commit}').trim() !== wechatRevision) throw new Error('微信组件源码版本不符')
  git('checkout', '--quiet', wechatRevision, '--', 'native-core', 'server/src', 'LICENSE')
}

export function prepareWechatInputs(source) {
  const manifest = JSON.parse(readSource(join(vendor, 'SOURCE.json')))
  if (manifest.repository !== repository || manifest.revision !== wechatRevision) throw new Error('微信静态资源来源不符')
  const license = readSource(join(source, 'LICENSE'))
  if (digest(license) !== manifest.sha256.LICENSE ||
      license.toString() !== readSource(join(vendor, 'LICENSE')).toString().replaceAll('\r\n', '\n')) {
    throw new Error('微信组件许可证不符')
  }
  for (const file of resources) {
    const bytes = readSource(join(vendor, basename(file)))
    if (digest(bytes) !== manifest.sha256[file]) throw new Error('微信静态资源 SHA256 校验失败：' + file)
    const path = join(source, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes, { flag: 'wx' })
  }
  return license
}

export async function bundleWechatOutbox(source, outfile) {
  await build({
    entryPoints: ['scripts/workbench/wechat-outbox.mjs'],
    alias: { 'wx-bridge': resolve(source, 'server/src'), zod: fileURLToPath(import.meta.resolve('zod')) },
    bundle: true, format: 'esm', platform: 'node', target: 'node24', minifyWhitespace: true, outfile,
  })
}

function verifyWindows(bytes) {
  const pe = bytes.length >= 64 ? bytes.readUInt32LE(0x3c) : 0
  if (pe < 64 || pe + 26 > bytes.length || bytes.readUInt16LE(0) !== 0x5a4d ||
      bytes.readUInt32LE(pe) !== 0x4550 || bytes.readUInt16LE(pe + 4) !== 0x8664 ||
      bytes.readUInt16LE(pe + 24) !== 0x20b || (bytes.readUInt16LE(pe + 22) & 0x2002) !== 2) {
    throw new Error('微信组件不是 Windows x64 可执行文件')
  }
  return bytes
}

export function crossWindowsWechat(env) {
  const { SPARK_WECHAT_WINDOWS_EXE: path, SPARK_WECHAT_WINDOWS_SHA256: expected } = env
  if (!path || !isAbsolute(path) || !expected) {
    throw new Error('交叉打包需要按 ' + wechatRevision + ' 构建的 SPARK_WECHAT_WINDOWS_EXE 及可信 SPARK_WECHAT_WINDOWS_SHA256')
  }
  const bytes = readSource(path)
  if (digest(bytes) !== expected.toLowerCase()) throw new Error('Windows 微信组件 SHA256 校验失败')
  return verifyWindows(bytes)
}

async function compile(source, file) {
  const target = join(source, 'target')
  console.log('Spark WeChat: building wx-native for ' + process.platform + '-' + process.arch)
  const cargo = spawn('cargo', ['build', '--release', '--locked', '-p', 'wx-native', '--manifest-path', 'native-core/Cargo.toml'], {
    cwd: source, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: target },
  })
  const [code, signal] = await once(cargo, 'close')
  if (code !== 0) throw new Error('微信组件编译失败：cargo ' + (code ?? signal))
  const bytes = readSource(join(target, 'release', file))
  if (process.platform === 'win32') return verifyWindows(bytes)
  if (process.platform === 'darwin' && process.arch === 'arm64' &&
      (bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== 0x0100000c || bytes.readUInt32LE(12) !== 2)) {
    throw new Error('微信组件不是 macOS arm64 可执行文件')
  }
  return bytes
}

export async function stageWechat(dist, { platform, arch }) {
  const native = process.platform === platform && process.arch === arch
  if (!native && !(process.platform === 'darwin' && platform === 'win32' && arch === 'x64')) {
    throw new Error('不支持交叉构建该平台的微信组件')
  }
  const supplied = native ? undefined : crossWindowsWechat(process.env)
  const source = mkdtempSync(join(realpathSync(tmpdir()), 'spark-wx-'))
  try {
    checkout(source)
    const license = prepareWechatInputs(source)
    const plugin = join(dist, 'wechat')
    mkdirSync(plugin)
    const file = platform === 'win32' ? 'wx.exe' : 'wx'
    const bytes = supplied ?? await compile(source, file)
    await bundleWechatOutbox(source, join(plugin, 'outbox.mjs'))
    writeFileSync(join(plugin, file), bytes, { flag: 'wx', mode: 0o755 })
    writeFileSync(join(plugin, 'LICENSE'), license, { flag: 'wx' })
    console.log('Spark WeChat: native component and outbox ready')
  } finally {
    rmSync(source, { force: true, recursive: true, maxRetries: 3 })
  }
}

if (import.meta.main) {
  await publish(['wechat'], dist => stageWechat(dist, process))
  console.log('spark-harness · 微信组件已构建到 dist/wechat/')
}
