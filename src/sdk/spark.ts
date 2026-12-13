import { DeepSeekHarness, type DeepSeekHarnessOptions } from '@deepseek-ai/dsh-sdk-client'
import { kernelRequire } from '../kernel.ts'
export type SparkHarnessOptions = DeepSeekHarnessOptions
/** Spark's named constructor defaults to the built-in kernel; explicit upstream launch overrides remain supported. */
export class SparkHarness extends DeepSeekHarness {
  constructor(options: SparkHarnessOptions = {}) {
    super({ ...options, dshBin: options.dshBin ?? kernelRequire().resolve('@deepseek-ai/dsh/lib/bin.js') })
  }
}
