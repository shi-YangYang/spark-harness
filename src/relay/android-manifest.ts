import { ANDROID_PACKAGE, androidVersionCode, MAX_ANDROID_CODE } from '../shared/android-version.ts'

const none = 0xffffffff
const android = 'http://schemas.android.com/apk/res/android'
const fields = new Map([
  [0x0101021b, 'versionCode'], [0x0101021c, 'versionName'], [0x0101000f, 'debuggable'],
  [0x0101020c, 'minSdkVersion'],
])
const frameworkNames = new Set(fields.values())
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Android 安装清单无效')
}

// AAPT compiled string pool. The project emits short, unstyled strings;
// bound both the number of references and the length decoded per reference.
function strings(pool: Buffer) {
  const count = pool.readUInt32LE(8)
  const start = pool.readUInt32LE(20)
  const utf8 = !!(pool.readUInt32LE(16) & 0x100)
  check(count > 0 && count <= 4096 && !pool.readUInt32LE(12) && start >= 28 + count * 4)
  return Array.from({ length: count }, (_, i) => {
    let pos = start + pool.readUInt32LE(28 + i * 4)
    if (!utf8) {
      const length = pool.readUInt16LE(pos)
      pos += 2
      check(length <= 1024 && pool.readUInt16LE(pos + length * 2) === 0)
      return pool.toString('utf16le', pos, pos + length * 2)
    }
    function length() {
      const first = pool.readUInt8(pos++)
      return first & 0x80 ? ((first & 0x7f) << 8) | pool.readUInt8(pos++) : first
    }
    const units = length()
    const bytes = length()
    check(units <= 1024 && bytes <= 4096 && pool.readUInt8(pos + bytes) === 0)
    const value = pool.toString('utf8', pos, pos + bytes)
    check(value.length === units)
    return value
  })
}

type Attribute = { type: number; value: number }

// Only parse the compiled manifest's structure and typed values, never raw
// substrings. Android resolves framework attributes by resource ID.
export function verifyAndroidManifest(xml: Buffer, version: string) {
  check(xml.readUInt32LE() === 0x00080003 && xml.readUInt32LE(4) === xml.length)
  let pool: string[] = []
  let resources: number[] = []
  let versionCode: number | undefined
  let application = false
  let sdk = false
  const stack: number[] = []
  for (let pos = 8; pos < xml.length;) {
    const kind = xml.readUInt16LE(pos)
    const header = xml.readUInt16LE(pos + 2)
    const size = xml.readUInt32LE(pos + 4)
    check(header >= 8 && size >= header && size % 4 === 0 && pos + size <= xml.length)
    const chunk = xml.subarray(pos, pos + size)
    pos += size
    if (kind === 1) {
      check(!pool.length && header === 28)
      pool = strings(chunk)
      continue
    }
    if (kind === 0x180) {
      check(header === 8 && !versionCode && !resources.length && size > 8 && size <= 8 + pool.length * 4)
      resources = Array.from({ length: (size - 8) / 4 }, (_, i) => chunk.readUInt32LE(8 + 4 * i))
      continue
    }
    check(header === 16 && size >= 24 && resources.length)
    if (kind === 0x100 || kind === 0x101) continue // Namespace declarations.
    const tag = chunk.readUInt32LE(20)
    check(chunk.readUInt32LE(16) === none && tag < pool.length)
    if (kind === 0x103) {
      check(stack.pop() === tag)
      continue
    }
    check(kind === 0x102 && stack.length < 32)
    const count = chunk.readUInt16LE(28)
    check(chunk.readUInt16LE(24) === 20 && chunk.readUInt16LE(26) === 20 && size === 36 + count * 20)
    const name = pool[tag]
    const depth = stack.push(tag)
    if (depth > 1 && name !== 'application' && name !== 'uses-sdk') continue
    const attrs = new Map<string, Attribute>()
    for (let offset = 36; offset < size; offset += 20) {
      const namespace = chunk.readUInt32LE(offset)
      const key = chunk.readUInt32LE(offset + 4)
      const field = pool[key]
      const expected = fields.get(resources[key])
      check(field && !attrs.has(field) && chunk.readUInt16LE(offset + 12) === 8)
      if (expected) check(field === expected && pool[namespace] === android)
      else check(!frameworkNames.has(field))
      if (field === 'package') check(namespace === none)
      const type = chunk.readUInt8(offset + 15)
      const value = chunk.readUInt32LE(offset + 16)
      if (type === 3) {
        const raw = chunk.readUInt32LE(offset + 8)
        check(value < pool.length && (raw === none || pool[raw] === pool[value]))
      }
      attrs.set(field, { type, value })
    }
    if (depth === 1) {
      check(!versionCode && name === 'manifest' && !attrs.has('split') && !attrs.has('versionCodeMajor'))
      const pkg = attrs.get('package')
      const label = attrs.get('versionName')
      const code = attrs.get('versionCode')
      check(pkg?.type === 3 && pool[pkg.value] === ANDROID_PACKAGE)
      check(label?.type === 3 && pool[label.value] === version && androidVersionCode(version) !== undefined)
      check(code?.type === 0x10 && code.value > 0 && code.value <= MAX_ANDROID_CODE)
      versionCode = code.value
    } else if (name === 'application') {
      check(depth === 2 && !application)
      for (const key of ['debuggable', 'testOnly']) {
        const flag = attrs.get(key)
        check(!flag || (flag.type === 0x12 && flag.value === 0))
      }
      application = true
    } else {
      const minimum = attrs.get('minSdkVersion')
      check(depth === 2 && !sdk && minimum?.type === 0x10 && minimum.value === 26)
      sdk = true
    }
  }
  check(!stack.length && versionCode !== undefined && application && sdk)
  return versionCode
}
