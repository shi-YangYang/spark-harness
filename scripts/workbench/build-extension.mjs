import { build } from 'esbuild'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { publish, readSource } from './publish.mjs'

// The login surface ships with the base application. It must work before the
// native Web Profile (and any signed Cordis extension) has even started.
async function buildLogin(out) {
  const root = 'web/src/entry/'
  const sources = [
    root + 'login.tsx', root + 'login.css', root + 'monitor.ts', 'web/src/friends/account-handle.ts', 'web/src/service-message.ts',
  ]
  for (const file of sources) readSource(file)
  const result = await build({
    entryPoints: [root + 'login.tsx', root + 'monitor.ts'], outdir: out,
    bundle: true, write: false, metafile: true, preserveSymlinks: true,
    platform: 'browser', target: 'es2022', jsx: 'automatic', minify: true, legalComments: 'inline',
  })
  for (const file of Object.keys(result.metafile.inputs)) {
    if (!file.startsWith('node_modules/') && !sources.includes(file)) throw new Error('Unexpected login input: ' + file)
  }
  mkdirSync(out)
  for (const name of ['login.js', 'login.css', 'monitor.js']) {
    const file = result.outputFiles.find(file => file.path === resolve(out, name))
    if (!file?.contents.length) throw new Error('Missing login output: ' + name)
    writeFileSync(file.path, file.contents)
  }
  writeFileSync(join(out, 'index.html'), readSource(root + 'index.html'))
}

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
  await buildLogin(join(out, 'entry'))
  console.log('spark-harness · Client extension:', file, result.outputFiles[0].contents.length, 'bytes')
}

if (import.meta.main) await publish(['web'], buildExtension)
