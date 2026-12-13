import { constants, existsSync, readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { preflightKernel } from './kernel-preflight.mjs'
import { kernelIntact } from '../src/kernel-contract.ts'
const root=resolve('.'), output=join(root,'dist/kernel'), vendor=join(root,'vendor/dsh-unregulated')
const key=createHash('sha256')
for (const file of ['package-lock.json','vendor/dsh-unregulated/SOURCE.json','scripts/patch-kernel.mjs','scripts/build-kernel.mjs','scripts/kernel-preflight.mjs','src/kernel-contract.ts']) key.update(readFileSync(file))
const fingerprint=key.digest('hex')
if (kernelIntact(output) && existsSync(join(output,'build-key')) && readFileSync(join(output,'build-key'),'utf8')===fingerprint) {
  console.log('Spark kernel: unchanged build inputs, reusing 1.2.0 product')
} else {
  await mkdir('dist',{recursive:true})
  const stage=await mkdtemp(join(root,'dist/.kernel-stage-'))
  try {
    console.log('Spark kernel: copying pristine dependencies into build product')
    await cp(join(root,'node_modules'),join(stage,'node_modules'),{recursive:true,dereference:true,mode:constants.COPYFILE_FICLONE,filter:p=>!p.endsWith('/.bin')})
    for (const name of ['home','tmp']) await mkdir(join(stage,name))
    const result=spawnSync(process.execPath,['--permission',...['scripts','src/kernel-contract.ts','package.json',vendor,stage].map(p=>'--allow-fs-read='+resolve(p)), '--allow-fs-write='+stage,join(root,'scripts/patch-kernel.mjs'),stage],{
      cwd:root,env:{HOME:join(stage,'home'),USERPROFILE:join(stage,'home'),DSH_HOME:join(stage,'home'),DSH_SURFACE:'web',DSH_BASE:join(stage,'node_modules/@deepseek-ai'),TMPDIR:join(stage,'tmp'),SystemRoot:process.env.SystemRoot},stdio:'inherit'})
    if (result.status!==0) throw new Error('Kernel patch process failed: '+result.status)
    const info=JSON.parse(readFileSync(join(stage,'kernel.json'),'utf8'))
    for (const file of Object.keys(info.files).filter(p=>p.endsWith('.js'))) {
      const check=spawnSync(process.execPath,['--check',join(stage,file)],{encoding:'utf8'})
      if(check.status!==0) throw new Error('Patched module syntax failed: '+file+'\n'+check.stderr)
    }
    if (!kernelIntact(stage)) throw new Error('Kernel entrypoint verification failed')
    await preflightKernel(stage)
    await Promise.all(['preflight.patch.json','preflight','home','tmp'].map(name=>rm(join(stage,name),{recursive:true,force:true})))
    console.log('Spark kernel: syntax and native SDK handshake passed')
    await writeFile(join(stage,'build-key'),fingerprint)
    const previous=output+'.previous'
    if (existsSync(previous)) await rm(previous,{recursive:true,force:true})
    if (existsSync(output)) await rename(output,previous)
    try { await rename(stage,output) } catch(error) { if(existsSync(previous)) await rename(previous,output); throw error }
    await rm(previous,{recursive:true,force:true})
    console.log('Spark kernel: published default patched core')
  } finally { await rm(stage,{recursive:true,force:true}) }
}
