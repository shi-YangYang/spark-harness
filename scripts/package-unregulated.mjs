import { cp, readFile, mkdir, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
const source = 'vendor/dsh-unregulated'
const manifest = JSON.parse(await readFile(join(source, 'SOURCE.json'), 'utf8'))
for (const [file, expected] of Object.entries(manifest.files)) {
  const hash = createHash('sha256').update(await readFile(join(source, file))).digest('hex')
  if (hash !== expected) throw new Error(`Vendored source changed: ${file}`)
}
await mkdir('dist/vendor', { recursive: true })
await rm('dist/vendor/dsh-unregulated', { recursive: true, force: true })
await cp(source, 'dist/vendor/dsh-unregulated', { recursive: true })
console.log(`dsh-unregulated ${manifest.version}: ${Object.keys(manifest.files).length} verified source files`)
