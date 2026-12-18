import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { type DesktopManifest, desktopManifestBytes, type DesktopTarget } from '../src/shared/desktop-release.ts'
import { manifestBytes, type ReleaseManifest } from '../src/shared/release.ts'
import { bundleManifestBytes } from '../src/shared/release-bundle.ts'

// Just the container markers. Neither fixture is an installable or executable application.
export function installerFixture(target: DesktopTarget, size = 2048) {
  const body = Buffer.alloc(size)
  if (target === 'darwin-arm64') {
    body.write('koly', size - 512)
    body.writeUInt32BE(4, size - 508)
    body.writeUInt32BE(512, size - 504)
  } else {
    body.write('MZ')
    body.writeUInt32LE(128, 60)
    body.write('PE', 128)
    body.write('\xef\xbe\xad\xdeNullsoftInst', 516, 'latin1')
  }
  return body
}

/** Each test publisher has an independent, in-memory signing key. */
export function releaseFixture() {
  const keys = generateKeyPairSync('ed25519')
  const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const paths = [
    'dist/src/main.js', 'dist/src/studio/index.js', 'dist/src/studio/host.js', 'dist/src/studio/friend-tools.js',
    'dist/src/relay/index.js',
    'dist/src/sdk/index.js', 'dist/src/sdk/protocol.js', 'dist/src/shared/team.js',
    'dist/web/client.js', 'dist/web/spark.svg', 'dist/web/spark.png',
  ]
  const files = new Map<string, Buffer>(paths.map(path => [path, Buffer.from('export {}')]))
  function pack(overrides: Partial<ReleaseManifest> = {}, source = files, payload?: Buffer) {
    const body = payload ?? gzipSync([...source].map(([path, file]) => path + '\t' + file.toString('base64')).join('\n'))
    const metadata = {
      format: 1 as const, app: 'spark-harness' as const, version: '0.2.0', notes: '工作台更新', runtime: '0'.repeat(64),
      size: body.length, sha256: createHash('sha256').update(body).digest('hex'), ...overrides,
    }
    const signature = sign(null, manifestBytes(metadata), keys.privateKey).toString('base64')
    return Buffer.concat([manifestBytes({ ...metadata, signature }), Buffer.from('\n'), body])
  }
  function desktop(target: DesktopTarget, overrides: Partial<DesktopManifest> = {}, body = installerFixture(target)) {
    const metadata = {
      format: 2 as const, app: 'spark-harness' as const, kind: 'desktop' as const, target,
      version: '0.2.0', notes: '整应用更新', size: body.length,
      sha256: createHash('sha256').update(body).digest('hex'), ...overrides,
    }
    const signature = sign(null, desktopManifestBytes(metadata), keys.privateKey).toString('base64')
    return Buffer.concat([desktopManifestBytes({ ...metadata, signature }), Buffer.from('\n'), body])
  }
  function joinBundle(workbench: Buffer, macos: Buffer, windows: Buffer) {
    const parts = [workbench, macos, windows].map(bytes => {
      const end = bytes.indexOf(10)
      return { manifest: JSON.parse(bytes.subarray(0, end).toString()), payload: bytes.subarray(end + 1) }
    })
    const metadata = {
      format: 3 as const, app: 'spark-harness' as const, kind: 'bundle' as const,
      workbench: parts[0].manifest, macos: parts[1].manifest, windows: parts[2].manifest,
    }
    const signature = sign(null, bundleManifestBytes(metadata), keys.privateKey).toString('base64')
    return Buffer.concat([bundleManifestBytes({ ...metadata, signature }), Buffer.from('\n'), ...parts.map(p => p.payload)])
  }
  function bundle({ version = '0.2.0', notes = '星火更新' }: { version?: string; notes?: string } = {}) {
    const fields = { version, notes }
    return joinBundle(pack(fields), desktop('darwin-arm64', fields), desktop('win32-x64', fields))
  }
  return { publicKey, files, pack, desktop, bundle, joinBundle }
}
