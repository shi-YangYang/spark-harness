import { build } from 'esbuild'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { publish, readSource } from './publish-workbench.mjs'

// The installed Web Profile serves its own HTML, entry point and CSS. This
// bundle is only a Cordis client contribution, never a standalone React root.
export async function buildExtension(stage) {
  const manifest = JSON.parse(readSource('package.json'))
  const file = manifest.exports['./client']
  const result = await build({
    entryPoints: ['web/src/plugin.tsx'],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    target: ['es2022'],
    jsx: 'automatic',
    external: ['react', 'react-dom', '@deepseek-ai/*'],
    loader: { '.css': 'text' },
    legalComments: 'inline',
    minify: true,
    banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory(require){
    const module = {exports:{}}, exports = module.exports;` },
    footer: { js: 'return module.exports.default ?? module.exports; }});' },
    outfile: file,
  })
  if (result.outputFiles.length !== 1 || file !== './dist/web/client.js') throw new Error('预计只生成一个工作台扩展')
  const out = join(stage, 'web')
  mkdirSync(out)
  for (const icon of ['spark.svg', 'spark.png']) writeFileSync(join(out, icon), readSource('web/public/' + icon))
  writeFileSync(join(out, 'client.js'), result.outputFiles[0].contents)
  console.log('spark-harness · Client extension:', file, result.outputFiles[0].contents.length, 'bytes')
}

if (import.meta.main) await publish(['web'], buildExtension)
