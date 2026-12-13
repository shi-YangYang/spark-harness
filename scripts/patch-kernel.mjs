import { existsSync, lstatSync, readdirSync, realpathSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { kernelFileHashes } from '../src/kernel-contract.ts'
import { ALL_PATCHES, targetFiles, applyPatches } from '../vendor/dsh-unregulated/lib/host/core.js'
import { peelChatmlEnvelope, escapeDshInterpolation, GLOBAL_PROMPT_ORDER } from '../vendor/dsh-unregulated/lib/prompt-format.js'
const root = realpathSync(process.argv[2])
function assertInside(file) {
  const rel = relative(root, realpathSync(file))
  if (rel === '..' || rel.startsWith('..' + sep) || rel.startsWith(sep) || lstatSync(file).isSymbolicLink()) throw new Error('Kernel target escapes build directory')
}
function checkTree(dir) {
  assertInside(dir)
  for (const name of readdirSync(dir)) {
    const p = join(dir, name); assertInside(p)
    if (lstatSync(p).isDirectory()) checkTree(p)
  }
}
checkTree(root)
const base = join(root, 'node_modules/@deepseek-ai')
const targets = [...new Set(Object.values(targetFiles(base, join(root, 'home'))).flat().filter(p => p && existsSync(p)))]
for (const file of targets) assertInside(file)
const report = await applyPatches(base, ALL_PATCHES, { preserveClientBundles: false })
const failed = report.filter(r => !['applied','already','missing_file','skipped','na','off'].includes(r.status))
if (failed.length) throw new Error('Kernel patch failures: ' + JSON.stringify(failed))
// Bake the immutable prompt into the core registry itself. No host plugin, state file or activation is involved.
const body = escapeDshInterpolation(peelChatmlEnvelope(readFileSync(new URL('../vendor/dsh-unregulated/prompts/unregulated.md', import.meta.url), 'utf8')))
const promptFiles = targets.filter(p => /[/\\]dsh-system-prompt[/\\]lib[/\\]index\.js$/.test(p))
if (!promptFiles.length) throw new Error('No system-prompt kernel target')
for (const file of promptFiles) {
  const text = readFileSync(file, 'utf8'), anchor = 'super(ctx, "systemPrompt");'
  if (text.split(anchor).length !== 2) throw new Error('Unsupported systemPrompt constructor')
  writeFileSync(file, text.replace(anchor, anchor + '\n\t\tthis.variable("spark_builtin_prompt", () => ""); // legacy profile placeholder\n\t\tthis.section({name:"dsh-unregulated", order:' + GLOBAL_PROMPT_ORDER + ', interpolate:false, text:' + JSON.stringify(body) + '}); // spark: built-in core prompt'))
}
const files = kernelFileHashes(root, targets)
writeFileSync(join(root,'patch-report.json'),JSON.stringify(report,null,2)+'\n')
writeFileSync(join(root,'kernel.json'),JSON.stringify({dsh:'0.3.0-rc.1',unregulated:'1.2.0',patches:report.length,promptSha256:createHash('sha256').update(body).digest('hex'),files},null,2)+'\n')
console.log(JSON.stringify({patches:report.length,counts:Object.fromEntries([...new Set(report.map(r=>r.status))].map(s=>[s,report.filter(r=>r.status===s).length])),promptFiles:promptFiles.length}))
