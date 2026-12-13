import { fileURLToPath } from 'node:url'
import { verifiedKernelRequire } from './kernel-contract.ts'

export const kernelRoot = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../dist/kernel/' : '../kernel/', import.meta.url))

/** The distributed personal kernel is a build product, never prepared in a user's home. */
export function kernelRequire() {
  return verifiedKernelRequire(kernelRoot)
}
