import { build } from 'esbuild'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

// The installed Web Profile serves its own HTML, entry point and CSS. This
// bundle is only a Cordis client contribution, never a standalone React root.
const manifest = JSON.parse(await readFile('package.json', 'utf8'))
const file = manifest.exports['./client']
const out = dirname(file)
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
if (result.outputFiles.length !== 1 || out !== './dist/web') throw new Error('预计只生成一个工作台扩展')
// Discard any obsolete SPA output from earlier checkouts, not the upstream dist.
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
for (const icon of ['spark.svg', 'spark.png']) await copyFile('web/public/' + icon, out + '/' + icon)
await writeFile(file, result.outputFiles[0].contents)
console.log('spark-harness · Client extension:', file, result.outputFiles[0].contents.length, 'bytes')
