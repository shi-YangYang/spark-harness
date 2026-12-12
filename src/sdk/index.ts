// Export the installed client, not a selected subset of its operations.
export * from '@deepseek-ai/dsh-sdk-client'
export {
  DeepSeekHarness as SparkHarness,
  type DeepSeekHarnessOptions as SparkHarnessOptions,
} from '@deepseek-ai/dsh-sdk-client'
export * as protocol from './protocol.ts'
export { openRuntime as openSparkHarness, type Launch as SparkLaunch } from './runtime.ts'
export type { Preferences as SparkPreferences } from '../shared/studio.ts'
