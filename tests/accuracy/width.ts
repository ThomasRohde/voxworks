// File-only validation on public pilot speech. No assisted vocabulary,
// prompt-derived hints, caption conditioning or microphone input.
import assert from 'node:assert/strict'
import {mkdir,readFile,writeFile,appendFile} from 'node:fs/promises'
import {join} from 'node:path'
import {joinWords} from '../../shared/asr.ts'
import {adapter,type DecoderTrial} from './node-engine.ts'
import {pilot} from './pilot.ts'
import {compare,paired,sha,type Observation} from './paired.ts'
import {inspect} from './insights.ts'
import {sourceDigest} from './provenance.ts'
import protocol from './protocol.json' with {type:'json'}
import policy from './width.json' with {type:'json'}

assert.equal(process.argv.length,2)
assert.equal(policy.stage,'validation')
assert.deepEqual(policy.widths,[4,8])
const scope=await pilot(policy.stage)
assert.equal(scope.pin,policy.manifest)
const source=await sourceDigest('.',['tests/accuracy/decoder.ts','tests/accuracy/node-engine.ts','shared/asr.ts'])
const method=await sourceDigest(import.meta.dirname,['width.ts','width.json','paired.ts','insights.ts','node-engine.ts'])
const folder='artifacts/paired/pilots'
await mkdir(folder,{recursive:true})
const progress=join(folder,'validation-import.counts.jsonl')
await writeFile(progress,JSON.stringify({policy,source,method})+'\n',{flag:'wx'})
const config:DecoderTrial={beam:4,lowCpu:true}
const engine=await adapter('.',config)
type Row=Observation & {beam:number;wall:number;cpu:number;rss:number;loads:number;loadTime:number;critical:number}
const left:Row[]=[],right:Row[]=[]
try{
  for(const locale of scope.locales){
    for await(const sample of scope.clips(locale)){
      const seconds=sample.pcm.length/engine.io.rate
      const trials=[]
      // Balance the order, then evaluate both outputs after inference.
      for(const width of (left.length%2?[8,4]:[4,8]) as (4|8)[]){
        config.beam=width
        engine.reset()
        const result=await engine.run(sample.pcm,{mode:'file',quality:'live',preference:'en-US',lock:locale,skipQueue:true})
        assert.equal(result.metrics.savedFrames+result.metrics.savedProbes,0)
        trials.push({width,result})
      }
      for(const {width,result} of trials){
        const m=result.metrics
        const hyp=joinWords(result.words)
        const scores=compare(sample.expected,hyp,locale)
        const d=inspect(sample.expected,hyp,locale,[])
        assert(!d.tooLong)
        const critical=d.byKind.filter(v=>v.kind!=='identity').reduce((n,v)=>n+v.sub+v.ins+v.del,0)
        const row:Row={beam:width,locale,source:protocol.source.id,seconds,
          input:sample.id,referenceHash:sample.referenceHash,recording:sample.id,
          mode:'file',condition:scope.stage,status:scores.normalized.emitted?'ok':'empty',
          wall:m.seconds,cpu:m.cpu,rss:m.rss,loads:m.loads,loadTime:m.loadTime,critical,scores}
        if(width===4)left.push(row)
        else right.push(row)
      }
      await appendFile(progress,JSON.stringify([left.at(-1),right.at(-1)])+'\n')
    }
    console.log(scope.stage,locale,left.length,'paired')
  }
}finally{engine.close()}
assert.equal(left.length,policy.n)
assert.equal(right.length,policy.n)
function aggregate(rows:Row[]){
  const sum=(k:'wall'|'cpu'|'seconds'|'loads'|'loadTime'|'critical')=>rows.reduce((s,v)=>s+v[k],0)
  return {wall:sum('wall'),cpu:sum('cpu'),peakSampledRss:Math.max(...rows.map(v=>v.rss)),
    loads:sum('loads'),loadTime:sum('loadTime'),rtf:sum('wall')/sum('seconds'),critical:sum('critical')}
}
function analyze(locale:string){
  const select=(list:Row[])=>list.filter(v=>locale==='all'||v.locale===locale)
  const a=select(left),b=select(right)
  const scores=paired(a,b,protocol.bootstrap,protocol.seed)
  return {locale,scores,control:aggregate(a),wide:aggregate(b)}
}
const total=analyze('all'),locales=scope.locales.map(analyze)
const change=total.scores.normalized.words.macro
assert(change)
const checks={
  lower:change.points<0,
  interval:!!change.ci95&&change.ci95[1]<0,
  perLanguage:locales.every(r=>(r.scores.normalized.words.macro?.points??1)<=protocol.targets.maximumRegressionPoints),
  sensitive:total.wide.critical<=total.control.critical,
  complete:total.scores.arm.every(x=>!x.failed&&!x.empty),
  cpu:total.wide.rtf<1&&total.wide.wall<1.5*total.control.wall
}
const eligible=Object.values(checks).every(Boolean)
const report={policy,source,method,version:engine.version,manifest:scope.pin,rows:sha(await readFile(progress)),
  total,locales,checks,eligible,requiresDevelopmentCheck:true,automaticallyEnabled:false}
await writeFile(join(folder,'validation-import.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'})
console.log(total.scores.normalized.words.macro,total.control.rtf,total.wide.rtf,checks,eligible)
