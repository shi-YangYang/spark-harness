import { execFileSync } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAdmin } from '../build-admin.mjs'
import { buildExtension } from './build-extension.mjs'
import { packageSources, source } from './package-unregulated.mjs'
import { directory, publish, readSource, stageSdkPolicy } from './publish.mjs'

function verifyEntries(stage) {
  const manifest = JSON.parse(readSource('package.json'))
  const entries = Object.values(manifest.exports).filter(file => file.startsWith('./dist/'))
  for (const file of ['./dist/src/main.js', ...entries]) {
    if (!lstatSync(join(stage, file.slice('./dist/'.length))).isFile()) {
      throw new Error('Missing workbench entry: ' + file)
    }
  }
}

export function prepareWorkbench({ production }) {
  const outputs = production ? ['src', source, 'web'] : [source, 'web']
  outputs.push('admin')
  return publish(outputs, async stage => {
    if (production) {
      const tsc = fileURLToPath(import.meta.resolve('typescript/bin/tsc'))
      execFileSync(process.execPath, [tsc, '-p', 'tsconfig.build.json', '--outDir', stage], { stdio: 'inherit' })
      stageSdkPolicy(stage)
    }
    packageSources(stage)
    await buildExtension(stage)
    await buildAdmin(stage)
    if (production) verifyEntries(stage)

    // The kernel owns its separate cache and preflight. A failed check must not publish the workbench.
    directory('dist/kernel')
    execFileSync(process.execPath, ['scripts/build-kernel.mjs'], { stdio: 'inherit' })
  })
}

if (import.meta.main) {
  await prepareWorkbench({ production: true })
  console.log('spark-harness · 工作台和 SDK 已构建到 dist/，运行 npm start 启动。')
}
