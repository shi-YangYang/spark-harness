import { writeFile } from 'node:fs/promises'
import { verifiedKernelRequire } from '../src/kernel-contract.ts'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Verify the real native handshake with an offline adapter; never perform inference. */
export async function preflightKernel(stage) {
  const patch=join(stage,'preflight.patch.json')
  const resolve=verifiedKernelRequire(stage).resolve
  const { HarnessClient } = await import(pathToFileURL(resolve('@deepseek-ai/dsh-sdk-client')).href)
  const provider={api:'openai-completions',baseURL:'http://127.0.0.1:1/v1',models:[{id:'probe',contextWindow:32768,maxTokens:1024,input:['text']}]}
  await writeFile(patch,JSON.stringify([{insert:[{id:'llm-pi-ai',name:resolve('@deepseek-ai/dsh-llm-pi-ai'),config:{providers:{'spark-build':provider}}}]}]))
  const client=new HarnessClient({dshBin:resolve('@deepseek-ai/dsh/lib/bin.js'),profile:'sdk-minimal',patches:[patch],dshHome:join(stage,'preflight'),processCwd:join(stage,'tmp'),env:{HOME:join(stage,'home'),DSH_HOME:join(stage,'preflight'),DSH_PRIMARY_RUNTIME:''}})
  try { client.start(); await client.initialize({cwd:join(stage,'tmp'),provider:'spark-build',model:'probe'}) }
  finally { await client.close() }
}
