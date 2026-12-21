import { easySearchPackage, kernelIdentity } from '../src/kernel-contract.ts'

/** Only the manifest and lock inputs used by release compatibility / shell staging. */
export function kernelFixture(file = 'node_modules/@deepseek-ai/dsh/lib/bin.js', hash = 'a'.repeat(64)) {
  const version = kernelIdentity.dsh
  return {
    kernel: { ...kernelIdentity, files: { [file]: hash } },
    packages: {
      '': { dependencies: { '@deepseek-ai/dsh': version, [easySearchPackage]: kernelIdentity.easySearch } },
      'node_modules/@deepseek-ai/dsh': { version },
      ['node_modules/' + easySearchPackage]: { version: kernelIdentity.easySearch },
    },
  }
}
