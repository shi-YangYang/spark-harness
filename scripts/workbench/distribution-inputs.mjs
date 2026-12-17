import { downloadArtifact } from '@electron/get'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, copyFile, mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { readSource } from './publish.mjs'

const nodeVersion = '24.24.0'
const nodeLicense = '0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b'
const nodeInputs = {
  'darwin-arm64': {
    name: 'node-bin-darwin-arm64', executable: 'node',
    archive: '33d41a71a187c489c5f17e26fabaa9b36dedeae6550e237d15780e0037705428',
    binary: '83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37',
  },
  'win32-x64': {
    name: 'node-win-x64', executable: 'node.exe',
    archive: '63d831a5fff0b793b459b5abcfaa7ab58d36956630ae0674d2a58012a70ba7f1',
    binary: '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e',
  },
}

export async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function verify(path, digest) {
  if (await sha256(path) !== digest) throw new Error('SHA256 校验失败：' + path)
}

// Always verify the private copy, even on an offline build. A shared cache
// cannot replace an archive between validation and extraction.
async function nodeInput(work, file, url, digest) {
  const target = join(work, file)
  const cache = process.env.SPARK_NODE_ARCHIVE_DIR
  if (cache) await copyFile(join(cache, file), target)
  else {
    const response = await fetch(url, { redirect: 'error' })
    if (!response.ok) throw new Error(file + ' 下载失败：HTTP ' + response.status)
    await pipeline(response.body, createWriteStream(target, { flags: 'wx' }))
  }
  await verify(target, digest)
  return target
}

export async function installNode(work, runtime, { platform, arch }) {
  if (readSource('.nvmrc').toString().trim() !== nodeVersion) throw new Error('请同步更新 Node 版本及发行校验值')
  const input = nodeInputs[platform + '-' + arch]
  const file = input.name + '-' + nodeVersion + '.tgz'
  const archive = await nodeInput(work, file, 'https://registry.npmjs.org/' + input.name + '/-/' + file, input.archive)
  const license = await nodeInput(work, 'LICENSE', 'https://raw.githubusercontent.com/nodejs/node/v' + nodeVersion + '/LICENSE', nodeLicense)
  const binary = 'package/bin/' + input.executable
  execFileSync('tar', ['-xzf', archive, '-C', work, binary], { stdio: 'inherit' })
  await verify(join(work, binary), input.binary)
  await mkdir(join(runtime, 'bin'))
  const destination = join(runtime, 'bin', input.executable)
  await rename(join(work, binary), destination)
  if (platform === 'darwin') await chmod(destination, 0o755)
  await rename(license, join(runtime, 'LICENSE.node'))
}

export async function electronZip(work, { platform, arch }, version) {
  const checksums = JSON.parse(readSource('node_modules/electron/checksums.json'))
  const file = 'electron-v' + version + '-' + platform + '-' + arch + '.zip'
  if (!checksums[file] || JSON.parse(readSource('node_modules/electron/package.json')).version !== version) {
    throw new Error('Electron 与锁定版本不一致，请先运行 npm ci')
  }
  const cache = process.env.SPARK_ELECTRON_ZIP_DIR
  const source = cache ? join(cache, file) : await downloadArtifact({
    artifactName: 'electron', version, platform, arch, checksums, cacheRoot: process.env.electron_config_cache,
  })
  await copyFile(source, join(work, file))
  await verify(join(work, file), checksums[file])
  return work
}
