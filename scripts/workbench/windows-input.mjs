import { createHash } from 'node:crypto'
import { appendFileSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { copyFile, cp, mkdir, rename } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { windowsCertificatePin } from '../../src/updates/windows-signature.ts'
import { sha256 } from './installer-files.mjs'

export const windowsInput = resolve('dist/windows-input')

// Bind every regular file, including hidden runtime content, to its exact
// relative path. Actions does not transport empty directories or file modes.
export async function windowsInputDigest(root, version, pin) {
  windowsCertificatePin(pin)
  const digest = createHash('sha256')
  const required = new Set([
    'spark.ico', 'app/Spark Harness.exe', 'app/resources/app.asar', 'app/resources/runtime/package.json',
    'app/resources/runtime/kernel.json', 'app/resources/runtime/bin/node.exe',
  ])
  async function visit(prefix) {
    const dir = join(root, prefix)
    for (const name of readdirSync(dir).sort()) {
      const relative = prefix + name
      const file = join(dir, name)
      const stat = lstatSync(file)
      if (stat.isDirectory()) {
        await visit(relative + '/')
      } else {
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('Windows 签名输入不允许文件链接')
        if (stat.size) required.delete(relative)
        const hash = stat.size < 1024 * 1024
          ? createHash('sha256').update(readFileSync(file)).digest('hex') : await sha256(file)
        digest.update(JSON.stringify([relative, hash]))
      }
    }
  }
  if (!lstatSync(root).isDirectory() || readdirSync(root).sort().join() !== 'app,spark.ico') {
    throw new Error('Windows 签名输入必须仅包含桌面应用和图标')
  }
  await visit('')
  if (required.size) throw new Error('Windows 桌面应用不完整')
  const manifest = JSON.parse(readFileSync(join(root, 'app/resources/runtime/package.json'), 'utf8'))
  if (manifest.name !== 'spark-harness' || manifest.sparkRuntime !== 'desktop-v1' ||
      manifest.version !== version || manifest.sparkWindowsCertSha256 !== pin) {
    throw new Error('Windows 桌面应用、发行版本或内置签名证书指纹不匹配')
  }
  return digest.digest('hex')
}

export async function stageWindowsInput(work, bundle, version, pin) {
  const { GITHUB_OUTPUT } = process.env
  if (!GITHUB_OUTPUT) throw new Error('缺少 Windows 构建作业输出')
  await mkdir('dist', { recursive: true })
  await mkdir(windowsInput)
  const app = join(windowsInput, 'app')
  try { await rename(bundle, app) }
  catch (error) {
    if (error.code !== 'EXDEV') throw error
    await cp(bundle, app, { recursive: true, force: false, errorOnExist: true })
  }
  await copyFile(join(work, 'spark.ico'), join(windowsInput, 'spark.ico'))
  const hash = await windowsInputDigest(windowsInput, version, pin)
  appendFileSync(GITHUB_OUTPUT, 'windows_input_sha256=' + hash + '\n')
  console.log('Windows 桌面应用已就绪，等待独立签名作业。')
}
