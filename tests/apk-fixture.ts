import { crc32, deflateRawSync } from 'node:zlib'

type Options = {
  version?: string; code?: number; packageName?: string; debug?: boolean
  manifest?: Buffer; duplicate?: string; omitDex?: boolean; dexSize?: number; stored?: boolean
}
const none = 0xffffffff

function shorts(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 2)
  values.forEach((v, i) => bytes.writeUInt16LE(v, i * 2))
  return bytes
}
function words(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((v, i) => bytes.writeUInt32LE(v, i * 4))
  return bytes
}
function chunk(kind: number, header: number, ...parts: Buffer[]) {
  const bytes = Buffer.concat(parts)
  return Buffer.concat([shorts(kind, header), words(8 + bytes.length), bytes])
}

// Minimal AAPT-style binary XML, no installable app or executable bytecode.
function binaryXml({ version = '1.2.3', code, packageName = 'com.sparkharness.android', debug }: Options) {
  const [major, minor, patch] = version.split('.').map(Number)
  const values = [
    'versionCode', 'versionName', 'minSdkVersion', 'debuggable', 'package',
    'manifest', 'uses-sdk', 'application', 'android', 'http://schemas.android.com/apk/res/android', packageName, version,
  ]
  let offset = 0
  const offsets: number[] = []
  const data = values.map(value => {
    offsets.push(offset)
    const bytes = Buffer.concat([shorts(value.length), Buffer.from(value, 'utf16le'), shorts(0)])
    offset += bytes.length
    return bytes
  })
  const pool = chunk(1, 28, words(values.length, 0, 0, 28 + 4 * values.length, 0, ...offsets),
    ...data, Buffer.alloc((4 - offset % 4) % 4))
  const resources = chunk(0x180, 8, words(0x0101021b, 0x0101021c, 0x0101020c, 0x0101000f))
  const attr = (name: number, type: number, value: number) =>
    words(name === 4 ? none : 9, name, type === 3 ? value : none, (type << 24) + 8, value)
  const open = (tag: number, ...attrs: Buffer[]) =>
    chunk(0x102, 16, words(1, none, none, tag), shorts(20, 20, attrs.length, 0, 0, 0), ...attrs)
  const close = (tag: number) => chunk(0x103, 16, words(1, none, none, tag))
  return chunk(3, 8, pool, resources, chunk(0x100, 16, words(1, none, 8, 9)),
    open(5, attr(0, 16, code ?? major * 1_000_000 + minor * 1000 + patch + 1), attr(1, 3, 11), attr(4, 3, 10)),
    open(6, attr(2, 16, 26)), close(6),
    open(7, ...(debug ? [attr(3, 18, none)] : [])), close(7), close(5),
    chunk(0x101, 16, words(1, none, 8, 9)))
}

export function apkFixture(options: Options = {}) {
  const files: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  function add(name: string, value: Buffer) {
    const body = options.stored ? value : deflateRawSync(value)
    const common = Buffer.concat([shorts(20, 0, options.stored ? 0 : 8, 0, 0),
      words(crc32(value), body.length, value.length), shorts(name.length, 0)])
    directory.push(Buffer.concat([words(0x02014b50), shorts(20), common, shorts(0, 0, 0), words(0, offset), Buffer.from(name)]))
    const local = Buffer.concat([words(0x04034b50), common, Buffer.from(name)])
    files.push(local, body)
    offset += local.length + body.length
    if (options.duplicate === name) directory.push(directory.at(-1)!)
  }
  add('AndroidManifest.xml', options.manifest ?? binaryXml(options))
  if (!options.omitDex) {
    const code = Buffer.alloc(options.dexSize ?? 112)
    code.write('dex\n038\0')
    words(code.length, 112, 0x12345678).copy(code, 32)
    add('classes.dex', code)
  }
  const index = Buffer.concat(directory)
  return Buffer.concat([...files, index, words(0x06054b50, 0), shorts(directory.length, directory.length),
    words(index.length, offset), shorts(0)])
}
