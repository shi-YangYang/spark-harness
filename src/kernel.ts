import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifiedKernelRequire } from './kernel-contract.ts'

// Only an installation manifest can select the shared desktop dependency tree.
// A checkout (including its compiled entry) keeps the isolated dist/kernel.
export function kernelLayout(root: string) {
  type Runtime = { sparkRuntime?: string; sparkRelayUrl?: string; sparkUpdatePublicKey?: string; sparkWindowsCertSha256?: string }
  const { sparkRuntime, sparkRelayUrl, sparkUpdatePublicKey, sparkWindowsCertSha256 }: Runtime =
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  if (sparkRuntime !== undefined && sparkRuntime !== 'desktop-v1') throw new Error('无法识别桌面运行时')
  const packaged = sparkRuntime === 'desktop-v1'
  return {
    packaged, kernel: packaged ? root : join(root, 'dist', 'kernel'),
    packagedRelayUrl: packaged ? sparkRelayUrl : undefined,
    packagedUpdatePublicKey: packaged ? sparkUpdatePublicKey : undefined,
    packagedWindowsCertSha256: packaged ? sparkWindowsCertSha256 : undefined,
  }
}

const root = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../' : '../../', import.meta.url))
export const {
  packaged: packagedRuntime, kernel: kernelRoot, packagedRelayUrl, packagedUpdatePublicKey, packagedWindowsCertSha256,
} = kernelLayout(root)

/** The distributed personal kernel is a build product, never prepared in a user's home. */
export function kernelRequire() {
  return verifiedKernelRequire(kernelRoot)
}
