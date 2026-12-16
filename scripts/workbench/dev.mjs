import { prepareWorkbench } from './build.mjs'

await prepareWorkbench({ production: false })
// Keep the source entry in this process so it handles arguments and shutdown directly.
await import('../../src/main.ts')
