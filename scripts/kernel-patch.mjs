import { lstatSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  ALL_PATCHES, applyPatches, findDshHome, summarizeApplyReport, targetFiles,
} from '../vendor/dsh-unregulated/lib/host/core.js'
import { repairHost } from '../vendor/dsh-unregulated/lib/host-compat.js'

const [stageArg, resultArg] = process.argv.slice(2)
if (!stageArg || !resultArg) throw new Error('Usage: kernel-patch.mjs <stage> <result>')

const stage = realpathSync(stageArg)
const base = realpathSync(join(stage, 'node_modules', '@deepseek-ai'))
const home = realpathSync(process.env.DSH_HOME || '')
const result = resolve(resultArg)

function insideStage(pathname) {
  const actual = realpathSync(pathname)
  const rel = relative(stage, actual)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error('Patch path escapes the kernel stage: ' + pathname)
  }
  return actual
}

if (process.env.DSH_SURFACE !== 'web') throw new Error('Patch process requires DSH_SURFACE=web')
if (realpathSync(process.env.DSH_BASE || '') !== base) throw new Error('Patch process DSH_BASE is not the staged kernel')
if (insideStage(home) !== home) throw new Error('Patch process DSH_HOME is not inside the stage')
if (realpathSync(findDshHome()) !== home) throw new Error('Patch process resolved another DSH_HOME')
const resultParent = relative(stage, result)
if (!resultParent || resultParent.startsWith('..') || isAbsolute(resultParent)) {
  throw new Error('Patch result path is outside the kernel stage')
}

function targetListing() {
  const files = targetFiles(base, home)
  const targets = []
  for (const value of Object.values(files)) {
    for (const file of Array.isArray(value) ? value : [value]) {
      if (!file) continue
      const actual = insideStage(file)
      const rel = relative(stage, actual).split(sep).join('/')
      if (!rel.startsWith('node_modules/')) throw new Error('Patch target is outside kernel node_modules: ' + rel)
      if (!lstatSync(actual).isFile()) throw new Error('Patch target is not a regular file: ' + rel)
      if (!targets.includes(rel)) targets.push(rel)
    }
  }
  if (!targets.length) throw new Error('Patch target list is empty')
  return targets
}

function removeBackups(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) removeBackups(path)
    else if (entry.isFile() && entry.name.endsWith('.dshunregulated.bak')) unlinkSync(path)
  }
}

const targets = targetListing()
const report = await applyPatches(base, ALL_PATCHES, { preserveClientBundles: false })
if (!Array.isArray(report) || report.length !== ALL_PATCHES.length) {
  throw new Error(`Patch report covers ${report?.length ?? 0} of ${ALL_PATCHES.length} definitions`)
}
const summary = summarizeApplyReport(report)
if (summary.failed.length) {
  const failed = summary.failed.map(row => `#${row.patch_id}:${row.status}`).join(', ')
  throw new Error('Kernel patch failures: ' + failed)
}
const repair = repairHost(stage)
if (!repair.ok || repair.missing.length) {
  throw new Error('Host compatibility repair failed: ' + (repair.error || repair.missing.join(', ')))
}
removeBackups(stage)

writeFileSync(result, JSON.stringify({
  report,
  targets,
  repair: {
    ok: repair.ok, checked: repair.checked, repaired: repair.repaired,
    skipped: repair.skipped, missing: repair.missing,
  },
  summary: { applied: summary.applied, already: summary.already, soft: summary.soft.length, failed: 0 },
}, null, 2) + '\n')
console.log(
  `Spark kernel patch: ${report.length} definitions, ${summary.applied} applied, ` +
  `${summary.already} already, ${summary.soft.length} soft; targets ${targets.length}; ` +
  `repair checked ${repair.checked}, repaired ${repair.repaired.length}`,
)
