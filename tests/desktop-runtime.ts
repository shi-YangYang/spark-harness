import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { kernelFixture } from './kernel-fixture.ts'

const { stageShell } = await import(new URL('../scripts/workbench/distribution-runtime.mjs', import.meta.url).href)

/** The real shell builder, with a tiny external runtime instead of a full installer. */
export function desktopRuntime(resources: string, platform = process.platform) {
  const project = JSON.parse(readFileSync('package.json', 'utf8'))
  const root = join(resources, 'runtime')
  const shell = join(resources, 'shell')
  const entry = 'node_modules/example/data.json'
  const contents = '{"title":"sample"}'
  const hash = createHash('sha256').update(contents).digest('hex')
  const { kernel, packages } = kernelFixture(entry, hash)
  const files = {
    [entry]: contents,
    'kernel.json': JSON.stringify(kernel),
    'package.json': '{"type":"module","sparkRuntime":"desktop-v1"}',
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages }),
    [platform === 'win32' ? 'bin/node.exe' : 'bin/node']: 'test binary',
    'dist/src/main.js': '// test service',
    'dist/web/client.js': '// test client',
    'dist/admin/admin.js': '// test admin',
  }
  for (const [file, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), bytes)
  }
  return { root, shell, project, entry, hash, stage: () => stageShell(shell, project, root, { platform }) }
}
