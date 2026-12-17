import { json } from 'node:stream/consumers'

// gh api --paginate --slurp returns one array per page. The PR files API
// stops after 3,000 entries; never accept a partial list as a docs-only PR.
// Avoid Node 24's synchronous UTF-8 reader on large, unevenly chunked pipes.
const pages = await json(process.stdin)
const expected = Number(process.env.CHANGED_FILES || NaN)
if (!Array.isArray(pages) || !pages.every(Array.isArray) || expected > 3000) {
  throw new Error('无法完整读取 PR 文件列表，请检查响应或拆分超大 PR')
}
const files = pages.flat()
if (files.length !== expected || files.some(file => !file.filename) ||
    new Set(files.map(file => file.filename)).size !== expected) {
  throw new Error('PR 文件列表缺失或重复，无法核对测试变更')
}

function code(path) {
  return /^(?:src|web\/src|scripts)\/[\s\S]+\.(?:[cm]?[jt]sx?|css|html|nsi|sh|ps1)$/.test(path)
    || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)
}

const changed = files.some(file => code(file.filename) || code(file.previous_filename))
const updated = files.some(file =>
  /^tests\/(?:[^/]+\.test|e2e\/.+\.spec)\.ts$/.test(file.filename)
  && file.status !== 'removed' && file.additions > 0 && /^\+[^\S\n]*\S/m.test(file.patch))

if (changed && !updated) {
  throw new Error('代码或工作流变更必须同步更新 tests/*.test.ts 或 tests/e2e/**/*.spec.ts 中的对应测试')
}
