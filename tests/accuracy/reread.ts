// Separated ablations on unassisted dictation. Never use on the main test.
// Only development fits ranges. Validation applies them without refitting.
// The ceiling (any variant) is diagnostic and cannot select a transcript.
import assert from 'node:assert/strict'
import {readFile,mkdir,writeFile,appendFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pilot} from './pilot.ts'
import {features,anomalies,stability,calibrate} from './plausibility.ts'
import {sha, tokens, edits,errors,zero,add,rate as errorRate} from './paired.ts'
import {adapter} from './node-engine.ts'
import {type Probe,estimate} from './probe-rules.ts'
import type {Locale} from '../../shared/languages.ts'
import {joinWords, type Word} from '../../shared/asr.ts'
import {transform,sameLanguage} from '../../shared/quality/window.ts'
import {evidence,reviewOnly,validWords} from '../../shared/quality/evidence.ts'
import {rate} from '../../shared/audio.ts'

const scope=await pilot(process.argv[2]??'development')
const stage=scope.stage
const folder=join('artifacts/paired','pilots')
await mkdir(folder,{recursive:true})
const dest=join(folder,stage+'-reread.json')
const detector=await readFile(join(folder,stage+'-language.json'))
const info=JSON.parse(detector.toString())
assert.equal(info.manifest,scope.pin)
assert.equal(info.stage,stage)
for(const [path,digest] of Object.entries(info.files)){
  assert(/^([a-z0-9-]+\/)+[a-z0-9-]+\.ts$/u.test(path))
  assert.equal(sha(await readFile(path)),digest)
}
const source=sha(await readFile('tests/accuracy/plausibility.ts'))
const experiment=sha(await readFile('tests/accuracy/reread.ts'))
const fitFile=join(folder,'development-reread.json')
const previous=stage==='validation'?await readFile(fitFile):undefined
const fitted=previous?JSON.parse(previous.toString()):undefined
if(fitted){
  assert.equal(fitted.stage,'development')
  assert.equal(fitted.manifest,scope.pin)
  assert.equal(fitted.source,source)
  assert.equal(fitted.experiment,experiment)
}
const start=performance.now()
const engine=await adapter('.')
const treatment=[
  {speed:1,pad:0,gain:1},
  {speed:1,pad:.32,gain:1},
  {speed:.98,pad:.2,gain:1},
  {speed:1,pad:0,gain:.75}
]
type Clip={id:string;locale:Locale;pcm:Float32Array;expected:string}
async function one(clip:Clip,trace:Probe[]){
  const {id,locale,pcm}=clip
  engine.reset()
  const seconds=pcm.length/rate
  const run=async(x:Float32Array,mode:'file'|'auto'|'manual',lock:Locale)=>{
    return engine.run(x,{mode,quality:'live',preference:'en-US',lock,skipQueue:true})
  }
  const live=await run(pcm,'auto','en-US')
  const chosen=live.decisions[0]?.language
  const initial=estimate(trace,'initial')
  const revised=estimate(trace,'mixed')
  // Only an acoustic challenge can nominate a second language. Do not
  // substitute the known language when either choice is wrong.
  const second=chosen&&initial&&sameLanguage(chosen,initial.language)&&revised?revised.language:chosen
  const change=!!chosen&&!!second&&!sameLanguage(chosen,second)
  const readings:Word[][]=[]
  const costs:number[]=[]
  if(chosen&&second&&seconds<=20){
    for(const trial of treatment){
      const adjusted=transform(pcm,trial)
      try{
        const result=await run(adjusted.samples,'file',second)
        readings.push(adjusted.align(result.words))
        costs.push(result.metrics.seconds)
      }finally{adjusted.samples.fill(0)}
    }
  }
  const base=live.words
  const [whole=base,pad=base,speed=base,gain=base]=readings
  // Limit the entire experiment to two plausible decoders per clip.
  // Never send the correct label or transcript to either of them.
  const loc=chosen??'en-US'
  const other=second??loc
  const candidates={live:base,whole,pad,speed,gain}
  const signal=features(base,loc,seconds)
  const alternative=features(whole,other,seconds)
  const variants=[pad,speed,gain].map(r=>stability(whole,r,other))
  const stable=variants.filter(x=>x.distance<=.08&&x.aligned).length
  const original={language:loc,words:base,start:0,end:seconds}
  const item=evidence(original,change?'language':'disagreement',{...original,language:other,words:whole})
  const safe=!!readings.length&&!!item&&!reviewOnly(item)&&validWords(base,original)&&base.length>=2&&whole.length>=3&&
    Math.abs(base[0].start-whole[0].start)<1.2&&Math.abs(base.at(-1)!.end-whole.at(-1)!.end)<1.2&&
    whole.length>=.6*base.length&&whole.length<=2.5*base.length
  // Reference words can now be opened for evaluation. Only a fixed
  // summary of the emitted acoustics and edit counts leaves this function.
  function score(words:Word[]){
    return edits(tokens(clip.expected,locale),tokens(joinWords(words),locale))
  }
  const counts={live:score(candidates.live),whole:score(whole),pad:score(pad),speed:score(speed),gain:score(gain)}
  return {id,locale,seconds,chosen,second,change,safe,valid:readings.length>0,signal,alternative,
    stable,variants,counts,firstSeconds:live.metrics.seconds,costs}
}
const progress=dest+'.counts.jsonl'
await writeFile(progress,JSON.stringify({stage,manifest:scope.pin,experiment,source,detector:sha(detector)})+'\n',{flag:'wx'})
const trials=[]
try{
  for(const locale of scope.locales){
    const traces=info.logs.find((r:{locale:string})=>r.locale===locale)
    const t=performance.now()
    for await(const clip of scope.clips(locale)){
      const sample=traces.rows.find((row:{id:string})=>row.id===clip.id)
      assert(sample)
      const observation=await one(clip,sample.trace)
      await appendFile(progress,JSON.stringify(observation)+'\n')
      trials.push(observation)
    }
    console.log(stage,locale,Math.round((performance.now()-t)/1000)+' s')
  }
}finally{engine.close()}

// Correctly selected development readings characterize ordinary output
// rates in each language. Selection never uses validation transcripts.
const fit:ReturnType<typeof calibrate>=fitted?.fit??calibrate(trials
  .filter(t=>t.chosen&&sameLanguage(t.chosen,t.locale)).map(t=>t.signal))
const records=trials.map(t=>{
  const before=anomalies(t.signal,fit)
  const after=anomalies(t.alternative,fit)
  const stable=t.stable>=2
  const credible=stable&&after<before
  const eligible=t.safe&&(t.change?stable&&after<=before:credible&&before>=2)
  return {...t,before,after,eligible}
})
type RecordType=typeof records[number]
type Name='live'|'whole'|'pad'|'speed'|'gain'
const options=['live','whole','pad','speed','gain'] as const
const policies=['live','whole','pad','speed','gain','safe','acoustic','stable','selective','ceiling'] as const
type Selection=typeof policies[number]
function choose(r:RecordType,key:Selection):Name {
  if(key==='ceiling')return options.reduce<Name>((best,next)=>
    errors(r.counts[best])<=errors(r.counts[next])?best:next,'live')
  if(key==='safe')return r.safe?'whole':'live'
  if(key==='acoustic')return r.safe&&r.change?'whole':'live'
  if(key==='stable')return r.safe&&r.stable>=2?'whole':'live'
  if(key==='selective')return r.eligible?'whole':'live'
  return key
}
function summary(policy:Selection,rows=records){
  const sums=zero()
  let improved=0,worse=0,revised=0,saved=0,lost=0
  for(const t of rows){
    const reading=choose(t,policy)
    if(t.valid&&reading!=='live')revised++
    const diff=errors(t.counts.live)-errors(t.counts[reading])
    if(diff>0){improved++;saved+=diff}
    else if(diff<0){worse++;lost-=diff}
    add(sums,t.counts[reading])
  }
  return {policy,clips:rows.length,revised,improved,worse,tied:rows.length-improved-worse,saved,lost,wer:errorRate(sums),...sums}
}
const summaries=policies.map(p=>summary(p))
const perLocale=scope.locales.map(locale=>({locale,rows:policies.map(p=>summary(p,records.filter(r=>r.locale===locale)))}))
const disagreement=[0,1,2,3].map(stable=>{
  const group=records.filter(r=>r.valid&&r.stable===stable)
  return {stable,whole:summary('whole',group),live:summary('live',group)}
})
const result={source,experiment,stage,manifest:scope.pin,version:engine.version,
  detector:sha(detector),calibration:previous?sha(previous):undefined,
  elapsed:(performance.now()-start)/1000,fit,treatment,disagreement,summaries,perLocale,records,
  note:'Pilot only. The ceiling uses references and cannot select words. Whole, pad, speed and gain are unconstrained counterfactuals for clips up to 20 seconds. Longer and empty-identification trials keep live output. The other selectors are independent of reference text. Fit on development and apply unchanged on validation. File reads include startup and may reuse a decoder. This experiment takes more compute than either production preset.'}
await writeFile(dest,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
console.table(summaries)
