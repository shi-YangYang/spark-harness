import { z } from 'zod'
import {
  desktopManifestBytes, type DesktopManifest, type DesktopTarget, MAX_INSTALLER_BYTES, parseDesktopManifest, verifyDesktopManifest,
} from './desktop-release.ts'
import {
  manifestBytes, MAX_MANIFEST_BYTES, MAX_RELEASE_BYTES, parseReleaseManifest, type ReleaseManifest,
  verifyReleaseManifest, verifyReleaseSignature,
} from './release.ts'

export const MAX_BUNDLE_MANIFEST_BYTES = 64 * 1024
const maxWorkbenchPayload = MAX_RELEASE_BYTES - MAX_MANIFEST_BYTES - 1
export const MAX_BUNDLE_BYTES = MAX_BUNDLE_MANIFEST_BYTES + 1 + maxWorkbenchPayload + 2 * MAX_INSTALLER_BYTES

const schema = z.strictObject({
  format: z.literal(3), app: z.literal('spark-harness'), kind: z.literal('bundle'),
  workbench: z.unknown(), macos: z.unknown(), windows: z.unknown(), signature: z.string().length(88),
})
export type BundleManifest = z.infer<typeof schema> & {
  workbench: ReleaseManifest; macos: DesktopManifest; windows: DesktopManifest
}

// One LF-terminated header followed by three raw payloads, in the same order.
// Preserve the canonical field order of each independently signed client manifest.
export function bundleManifestBytes(input: Omit<BundleManifest, 'signature'> & { signature?: string }) {
  const { format, app, kind, workbench, macos, windows, signature } = input
  return Buffer.from(JSON.stringify({
    format, app, kind,
    workbench: JSON.parse(manifestBytes(workbench).toString()),
    macos: JSON.parse(desktopManifestBytes(macos).toString()),
    windows: JSON.parse(desktopManifestBytes(windows).toString()),
    signature,
  }))
}

function readBundle(input: unknown, workbenchManifest: (item: unknown) => ReleaseManifest,
  desktopManifest: (item: unknown, target: DesktopTarget) => DesktopManifest): BundleManifest {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new Error('合并更新包清单格式无效')
  const { format, app, kind, signature } = parsed.data
  const workbench = workbenchManifest(parsed.data.workbench)
  const macos = desktopManifest(parsed.data.macos, 'darwin-arm64')
  const windows = desktopManifest(parsed.data.windows, 'win32-x64')
  if ([macos, windows].some(item => item.version !== workbench.version || item.notes !== workbench.notes)) {
    throw new Error('合并更新包中的版本或说明不一致')
  }
  return { format, app, kind, workbench, macos, windows, signature }
}

export function parseBundleManifest(input: unknown): BundleManifest {
  return readBundle(input, parseReleaseManifest, parseDesktopManifest)
}

export function verifyBundleManifest(input: unknown, publicKey: string): BundleManifest {
  const manifest = readBundle(input,
    item => verifyReleaseManifest(item, publicKey), (item, target) => verifyDesktopManifest(item, publicKey, target))
  const { signature, ...metadata } = manifest
  verifyReleaseSignature(bundleManifestBytes(metadata), signature, publicKey)
  return manifest
}
