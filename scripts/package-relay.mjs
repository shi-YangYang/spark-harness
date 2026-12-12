import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The relay is a separate trust boundary. Ship neither the SDK nor the workbench.
const project = JSON.parse(readFileSync('package.json', 'utf8'))
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const zod = lock.packages['node_modules/zod']
if (!zod.integrity || Object.keys(zod.dependencies ?? {}).length) {
  throw new Error('Review the relay dependency closure before packaging this version of zod')
}
const out = 'dist/relay'
const manifest = {
  name: 'spark-harness-relay', version: project.version, private: true,
  type: 'module', license: project.license, engines: project.engines,
  scripts: { start: 'node src/main.ts relay' },
  dependencies: { zod: zod.version },
}
mkdirSync(join(out, 'src/shared'), { recursive: true })
cpSync('src/relay', join(out, 'src/relay'), { recursive: true })
for (const file of ['LICENSE', 'src/main.ts', 'src/shared/team.ts', 'src/shared/database.ts']) {
  copyFileSync(file, join(out, file))
}
writeFileSync(join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
writeFileSync(join(out, 'package-lock.json'), JSON.stringify({
  name: manifest.name, version: manifest.version, lockfileVersion: lock.lockfileVersion,
  requires: true, packages: { '': manifest, 'node_modules/zod': zod },
}, null, 2) + '\n')
