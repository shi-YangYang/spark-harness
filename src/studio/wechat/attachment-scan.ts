import { parentPort, workerData } from 'node:worker_threads'
import { sensitive } from '../public-files.ts'

const buffer: ArrayBuffer = workerData
if (sensitive.test(Buffer.from(buffer).toString('utf8'))) parentPort!.postMessage(null)
else parentPort!.postMessage(buffer, [buffer])
