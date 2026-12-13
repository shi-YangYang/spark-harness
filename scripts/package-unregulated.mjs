import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { publish, readSource } from './publish-workbench.mjs'

export const source = 'vendor/dsh-unregulated'

export function packageSources(stage) {
  const contents = readSource(join(source, 'SOURCE.json'))
  const manifest = JSON.parse(contents)
  const out = join(stage, source)
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'SOURCE.json'), contents)
  for (const [file, expected] of Object.entries(manifest.files)) {
    if (/[\\:]/.test(file) || file.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('Invalid vendored path: ' + file)
    }
    const bytes = readSource(join(source, file))
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error('Vendored source changed: ' + file)
    }
    const target = join(out, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes, { flag: 'wx' })
  }
  console.log(`dsh-unregulated ${manifest.version}: ${Object.keys(manifest.files).length} verified source files`)
}

if (import.meta.main) await publish([source], packageSources)
