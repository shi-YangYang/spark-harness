// Export the installed client, not a selected subset of its operations.
export * from '@deepseek-ai/dsh-sdk-client'
export {
  DeepSeekHarness as SparkHarness,
  type DeepSeekHarnessOptions as SparkHarnessOptions,
} from '@deepseek-ai/dsh-sdk-client'
export * as protocol from './protocol.ts'
