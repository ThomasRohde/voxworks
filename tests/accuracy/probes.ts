// Development-only language evidence. Frozen audio is prepared separately.
// The scoring script has no access to reference text or stored audio.
import {mkdir,writeFile,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pilot} from './pilot.ts'
import {adapter} from './node-engine.ts'
import {sha} from './paired.ts'

const scope=await pilot(process.argv[2]??'development')
const engine=await adapter('.')
const folder=join('artifacts/paired','pilots')
await mkdir(folder,{recursive:true})
const logs=[]
const started=performance.now()
try{
  for(const locale of scope.locales){
    const block=performance.now()
    const rows=[]
    for await(const {id,pcm} of scope.clips(locale)){
      const trace=engine.probes(pcm,'en-US')
      rows.push({id,seconds:pcm.length/engine.io.rate,trace})
    }
    logs.push({locale,rows,elapsed:(performance.now()-block)/1000})
    console.log(scope.stage,locale,rows.length,Math.round((performance.now()-block)/1000)+'s')
  }
}finally{engine.close()}
const fields=['shared/asr.ts','shared/recognition.ts','src/speech/level.ts','tests/accuracy/node-engine.ts','tests/accuracy/probes.ts']
const files=Object.fromEntries(await Promise.all(fields.map(async f=>[f,sha(await readFile(f))])))
await writeFile(join(folder,scope.stage+'-language.json'),JSON.stringify({
  version:engine.version,manifest:scope.pin,stage:scope.stage,files,elapsed:(performance.now()-started)/1000,logs
},null,2)+'\n',{flag:'wx'})
