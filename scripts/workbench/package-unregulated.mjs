import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { publish, readSource } from './publish.mjs'

export const source = 'vendor/dsh-unregulated'

/** Validate the listed kernel runtime sources as data. Never import the vendor code during a build. */
export function readSources(root = '.') {
  const dir = join(root, source)
  const contents = readSource(join(dir, 'SOURCE.json'))
  const manifest = JSON.parse(contents)
  const files = new Map([['SOURCE.json', contents]])
  for (const [file, expected] of Object.entries(manifest.files)) {
    if (/[\\:]/.test(file) || file.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('Invalid vendored path: ' + file)
    }
    const bytes = readSource(join(dir, file))
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error('Vendored source changed: ' + file)
    }
    files.set(file, bytes)
  }
  return { manifest, files, sourceSha256: createHash('sha256').update(contents).digest('hex') }
}

export function packageSources(stage) {
  const { manifest, files } = readSources()
  for (const [file, bytes] of files) {
    const target = join(stage, source, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes, { flag: 'wx' })
  }
  console.log(`dsh-unregulated ${manifest.version} kernel runtime: ${files.size - 1} verified files`)
}

if (import.meta.main) await publish([source], packageSources)
