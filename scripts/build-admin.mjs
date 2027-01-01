import { build } from 'esbuild'
import { copyFileSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export async function buildAdmin(stage) {
  const out = join(stage, 'admin')
  const root = 'web/src/admin/'
  const sources = [
    'download.html', 'download.tsx', 'download.css', 'format.ts', 'requestDeadline.ts',
    'admin.tsx', 'api.ts', 'transport.ts', 'upload.ts', 'admin.css', 'index.html', 'icons.tsx', 'controls.tsx', 'dialogs.tsx',
    'Releases.tsx', 'ReleaseBundle.tsx', 'ReleaseDrawer.tsx', 'Accounts.tsx', 'Login.tsx', 'Official.tsx', 'Audit.tsx', 'console.css',
  ].map(file => root + file)
  const icon = 'web/public/spark.svg'
  sources.push('src/shared/android-version.ts', 'src/shared/upload.ts', 'web/src/service-message.ts')
  for (const file of [...sources, icon]) {
    if (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file)) {
      throw new Error('Expected a regular file with no symlinks: ' + file)
    }
  }
  const result = await build({
    entryPoints: [root + 'admin.tsx', root + 'download.tsx'], outdir: out,
    bundle: true, write: false, metafile: true, preserveSymlinks: true,
    target: 'es2022', platform: 'browser', jsx: 'automatic', minify: true, legalComments: 'inline',
    tsconfigRaw: { compilerOptions: { alwaysStrict: true } },
  })
  for (const file of Object.keys(result.metafile.inputs)) {
    if (!file.startsWith('node_modules/') && !sources.includes(file)) throw new Error('Unexpected admin input: ' + file)
  }
  mkdirSync(out, { recursive: true })
  for (const name of ['admin.js', 'admin.css', 'download.js', 'download.css']) {
    const path = resolve(out, name)
    const file = result.outputFiles.find(file => file.path === path)
    if (!file?.contents.length) throw new Error('Missing admin output: ' + name)
    writeFileSync(path, file.contents)
  }
  copyFileSync(icon, join(out, 'spark.svg'))
  for (const name of ['index.html', 'download.html']) copyFileSync(root + name, join(out, name))
}
