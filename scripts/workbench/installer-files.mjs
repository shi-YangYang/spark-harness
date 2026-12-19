import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { directory } from './publish.mjs'

const destination = 'dist/installers'

// Local builds take the pair from one source, never a mixture of overrides
// and GitHub variables. The certificate is public, scoped to spark-release.
export function installerSettings(verification, env = process.env, execute = execFileSync) {
  const names = ['SPARK_INSTALLER_RELAY_URL', verification]
  const explicit = env.GITHUB_ACTIONS === 'true' || names.some(name => env[name] !== undefined)
  function variable(name) {
    if (explicit) return env[name]
    const args = ['variable', 'get', name, '--json', 'value']
    if (name === 'SPARK_ANDROID_CERT_SHA256_V2') args.push('--env', 'spark-release')
    try {
      const output = execute('gh', args, {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000,
      })
      const { value } = JSON.parse(output)
      if (typeof value === 'string' && value) return value
    } catch { /* Do not print CLI output, credentials or invalid input. */ }
    throw new Error('无法读取仓库变量 ' + name + '。请检查 gh 登录和仓库变量，或同时设置 ' + names.join(' 和 '))
  }
  return Object.fromEntries(names.map(name => [name, variable(name)]))
}

export async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export function checkDestination(file) {
  if (!directory('dist') || !directory(destination)) return
  for (const name of [file, file + '.sha256']) {
    if (lstatSync(join(destination, name), { throwIfNoEntry: false })) {
      throw new Error('发行文件已存在，请更改版本或先移走旧文件：' + join(destination, name))
    }
  }
}

// Put both files on the destination volume first. Exclusive links cannot
// overwrite an earlier release, even when two builds finish concurrently.
export async function publishInstaller(source, expectedHash) {
  const file = basename(source)
  checkDestination(file)
  await mkdir(destination, { recursive: true })
  const staging = await mkdtemp(join(destination, '.install-'))
  const artifact = join(destination, file)
  const checksum = artifact + '.sha256'
  try {
    const payload = join(staging, file)
    await copyFile(source, payload)
    const hash = await sha256(payload)
    if (expectedHash && hash !== expectedHash) throw new Error('安装包与已校验的签名成品不符')
    await writeFile(payload + '.sha256', hash + '  ' + file + '\n')
    await link(payload + '.sha256', checksum)
    try { await link(payload, artifact) }
    catch (error) { await rm(checksum); throw error }
    console.log(resolve(artifact) + '\n' + resolve(checksum) + '\nSHA256 ' + hash)
  } finally { await rm(staging, { recursive: true, force: true }) }
}
