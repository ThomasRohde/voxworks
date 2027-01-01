// A controlled CPU ablation of the v10 full-context search width.
// This programme cannot read the held-out comparison split.
import assert from 'node:assert/strict'
import {readFile,mkdir,writeFile,appendFile} from 'node:fs/promises'
import {join} from 'node:path'
import {cpus} from 'node:os'
import {joinWords} from '../../shared/asr.ts'
import {pilot} from './pilot.ts'
import {adapter,type DecoderTrial} from './node-engine.ts'
import {compare,paired,type Observation} from './paired.ts'
import {sourceDigest} from './provenance.ts'
import protocol from './protocol.json' with {type:'json'}

const input=await pilot(process.argv[2]??'development')
const folder='artifacts/paired/pilots'
await mkdir(folder,{recursive:true})
const pathname=join(folder,input.stage+'-decoder.json')
const source=await sourceDigest('.',['tests/accuracy/decoder.ts','tests/accuracy/node-engine.ts','shared/asr.ts'])
const variants=[
  {name:'reference',mode:'manual',beam:4,lowCpu:true},
  {name:'greedy',mode:'manual',beam:1,lowCpu:true},
  {name:'wide',mode:'manual',beam:8,lowCpu:true},
  {name:'standard',mode:'manual',beam:4,lowCpu:false},
  {name:'reference',mode:'file',beam:4,lowCpu:true},
  {name:'greedy',mode:'file',beam:1,lowCpu:true},
  {name:'wide',mode:'file',beam:8,lowCpu:true}
] as const
if(input.stage==='validation'){
  const prior=JSON.parse(await readFile(join(folder,'development-decoder.json'),'utf8'))
  assert.equal(prior.source,source)
  assert.equal(prior.manifest,input.pin)
  assert.deepEqual(prior.variants,variants)
}
const progress=pathname+'.counts.jsonl'
await writeFile(progress,JSON.stringify({stage:input.stage,manifest:input.pin,source,variants})+'\n',{flag:'wx'})
const config:DecoderTrial={beam:4,lowCpu:true}
const engine=await adapter('.',config)
type Row=Observation & {name:string;cpu:number;time:number;loads:number;loadTime:number;resident:number}
const rows:Row[]=[]
const start=performance.now()
let rotation=0
try{
  for(const locale of input.locales){
    for await(const clip of input.clips(locale)){
      const seconds=clip.pcm.length/engine.io.rate
      const runs=[]
      // Balance the position of model loads. All runs decode independently.
      for(let j=0;j<variants.length;j++){
        const variant=variants[(rotation+j)%variants.length]
        config.beam=variant.beam
        config.lowCpu=variant.lowCpu
        engine.reset()
        const res=await engine.run(clip.pcm,{mode:variant.mode,preference:'en-US',quality:'live',lock:locale,skipQueue:true})
        assert.equal(res.metrics.savedFrames+res.metrics.savedProbes,0)
        runs.push({variant,res})
      }
      rotation++
      for(const {variant,res} of runs){
        const {mode,name}=variant
        const m=res.metrics
        const scores=compare(clip.expected,joinWords(res.words),locale)
        rows.push({input:clip.id,recording:clip.id,referenceHash:clip.referenceHash,source:protocol.source.id,seconds,
          condition:input.stage,mode,name,locale,status:scores.normalized.emitted?'ok':'empty',
          scores,cpu:m.cpu,time:m.seconds,loads:m.loads,loadTime:m.loadTime,resident:m.rss})
      }
      await appendFile(progress,JSON.stringify(rows.slice(-variants.length))+'\n')
    }
    console.log(input.stage,locale,rotation,Math.round((performance.now()-start)/1000)+'s')
  }
}finally{engine.close()}
function aggregate(set:Row[]){
  const sum=(field:'cpu'|'time'|'seconds'|'loads'|'loadTime')=>set.reduce((s,r)=>s+r[field],0)
  return {cpuSeconds:sum('cpu'),seconds:sum('time'),rtf:sum('time')/sum('seconds'),
    loads:sum('loads'),loadSeconds:sum('loadTime'),peakSampledRss:Math.max(...set.map(x=>x.resident))}
}
const tests=variants.filter(v=>v.name!=='reference').flatMap(v=>{
  const blocks=rows.filter(x=>x.mode===v.mode)
  return ['all',...input.locales].map(locale=>{
    const clips=blocks.filter(r=>locale==='all'||locale===r.locale)
    const control=clips.filter(r=>r.name==='reference')
    const experiment=clips.filter(r=>r.name===v.name)
    const {n,normalized,strict}=paired(control,experiment,protocol.bootstrap,protocol.seed)
    return {locale,mode:v.mode,name:v.name,n,normalized:normalized.words,strict:strict.words,
      reference:aggregate(control),variant:aggregate(experiment)}
  })
})
await writeFile(pathname,JSON.stringify({
  manifest:input.pin,source,variants,stage:input.stage,cpu:cpus()[0].model,version:engine.version,
  note:'Known language, one CPU thread. Width affects full-context passes. No changes to initial greedy decoding. Cyclic order balances model loading. Resident memory is sampled after each decode.',
  tests
},null,2)+'\n',{flag:'wx'})
console.table(tests.filter(x=>x.locale==='all').map(r=>({
  mode:r.mode,name:r.name,n:r.n,reference:r.normalized.before.macro,variant:r.normalized.after.macro,
  gain:r.normalized.macro?.relativeReduction,rtf:r.variant.rtf
})))
