const { createHash } = require('node:crypto')
const { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync } = require('node:fs')
const { join } = require('node:path')

class IntegrityError extends Error {
  constructor() { super('应用文件缺失或已更改，请从可信来源重新安装 Spark Harness。') }
}

// Only these two hashes go inside app.asar. Authenticate the original manifest
// bytes before accepting any external file list, even if it is valid JSON.
function runtimeIntegrity(root, platform, expected) {
  const check = ok => { if (!ok) throw new IntegrityError() }
  const directory = path => check(lstatSync(path).isDirectory())
  const regular = path => check(lstatSync(path).isFile())
  directory(root)
  const manifest = join(root, 'kernel.json')
  regular(manifest)
  const bytes = readFileSync(manifest)
  const kernel = createHash('sha256').update(bytes).digest('hex')
  if (expected !== undefined) check(kernel === expected.kernel)

  // Stream the bundled Node executable through the same bounded buffer as
  // the smaller files. Never follow a link in a protected directory or leaf.
  const buffer = Buffer.allocUnsafe(256 * 1024)
  function digest(path) {
    regular(path)
    const hash = createHash('sha256')
    const fd = openSync(path, 'r')
    try {
      let count
      while ((count = readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, count))
    } finally { closeSync(fd) }
    return hash.digest('hex')
  }

  const { files } = JSON.parse(bytes)
  check(files && typeof files === 'object' && !Array.isArray(files) && Object.keys(files).length)
  for (const [file, hash] of Object.entries(files)) {
    const parts = file.split('/')
    check(parts[0] === 'node_modules' && parts.length > 1 &&
      parts.every(name => name && !/[\\:\0]|[. ]$/.test(name)))
    let path = root
    for (const part of parts.slice(0, -1)) {
      path = join(path, part)
      directory(path)
    }
    check(digest(join(path, parts.at(-1))) === hash)
  }

  const code = createHash('sha256')
  const add = file => code.update(JSON.stringify([file, digest(join(root, file))]))
  function visit(dir) {
    const path = join(root, dir)
    directory(path)
    for (const name of readdirSync(path).sort()) {
      const file = dir + '/' + name
      if (lstatSync(join(root, file)).isDirectory()) visit(file)
      else add(file)
    }
  }
  add('package.json')
  add('package-lock.json')
  directory(join(root, 'bin'))
  add(platform === 'win32' ? 'bin/node.exe' : 'bin/node')
  visit('dist')
  regular(join(root, 'dist/src/main.js'))
  regular(join(root, 'dist/web/client.js'))
  return { kernel, code: code.digest('hex') }
}

function verifyRuntime(root) {
  try {
    const expected = JSON.parse(readFileSync(join(__dirname, 'integrity.json'), 'utf8'))
    const actual = runtimeIntegrity(root, process.platform, expected)
    if (actual.code !== expected.code ||
        JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).sparkRuntime !== 'desktop-v1') throw new IntegrityError()
  } catch {
    // Never surface paths, low-level filesystem errors, or parsed file content.
    throw new IntegrityError()
  }
}

module.exports = { IntegrityError, runtimeIntegrity, verifyRuntime }
