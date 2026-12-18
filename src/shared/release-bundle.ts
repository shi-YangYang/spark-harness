import { z } from 'zod'
import {
  desktopManifestBytes, type DesktopManifest, MAX_INSTALLER_BYTES, verifyDesktopManifest,
} from './desktop-release.ts'
import {
  manifestBytes, MAX_MANIFEST_BYTES, MAX_RELEASE_BYTES, type ReleaseManifest,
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

export function verifyBundleManifest(input: unknown, publicKey: string): BundleManifest {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new Error('合并更新包清单格式无效')
  const { format, app, kind, signature } = parsed.data
  const workbench = verifyReleaseManifest(parsed.data.workbench, publicKey)
  const macos = verifyDesktopManifest(parsed.data.macos, publicKey, 'darwin-arm64')
  const windows = verifyDesktopManifest(parsed.data.windows, publicKey, 'win32-x64')
  if ([macos, windows].some(item => item.version !== workbench.version || item.notes !== workbench.notes)) {
    throw new Error('合并更新包中的版本或说明不一致')
  }
  const metadata = { format, app, kind, workbench, macos, windows }
  verifyReleaseSignature(bundleManifestBytes(metadata), signature, publicKey)
  return { ...metadata, signature }
}
