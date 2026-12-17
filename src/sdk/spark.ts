import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { DeepSeekHarness, type DeepSeekHarnessOptions } from '@deepseek-ai/dsh-sdk-client'
import { kernelRequire } from '../kernel.ts'
import { requireWorkspace } from '../program-paths.ts'

export type SparkHarnessOptions = DeepSeekHarnessOptions

/** Use Spark's own profile unless the caller explicitly selects a child home. */
export class SparkHarness extends DeepSeekHarness {
  constructor(options: SparkHarnessOptions = {}) {
    const sparkHome = options.env?.SPARK_HOME || process.env.SPARK_HOME || resolve(homedir(), '.spark-harness')
    if (options.dshBin === undefined) {
      const cwd = resolve(options.processCwd ?? process.cwd())
      requireWorkspace(cwd)
      if (options.cwd) requireWorkspace(resolve(options.cwd))
      options = { ...options, patches: [...options.patches ?? [], resolve(import.meta.dirname, 'program-files.patch.yml')] }
    }
    // The native client prioritizes dshHome over env.DSH_HOME. Never inherit the parent's DSH_HOME by default.
    super({
      ...options,
      dshBin: options.dshBin ?? kernelRequire().resolve('@deepseek-ai/dsh/lib/bin.js'),
      dshHome: options.dshHome ?? (options.env?.DSH_HOME ? undefined : resolve(sparkHome, 'sdk')),
    })
  }
}
