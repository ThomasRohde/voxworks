// Separate an acoustic handover from a genuine pause on pilot speech.
// No evaluation prompts or external services. No user audio or identity.
import assert from 'node:assert/strict'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {adapter} from './node-engine.ts'
import {pilot} from './pilot.ts'
import {asDocument} from './measure.ts'
import {sha,compare,family,rate as wer,zero,add} from './paired.ts'
import {combine,rate} from '../../shared/audio.ts'
import type {Locale} from '../../shared/languages.ts'
import {sourceDigest} from './provenance.ts'

const scope=await pilot(process.argv[2]??'development')
const out='artifacts/paired/experiments'
const tag=process.argv[3]??'trial'
assert(/^[a-z0-9-]+$/.test(tag))
await mkdir(out,{recursive:true})
const source=await sourceDigest('.',['shared/quality','src/speech'])
const method=sha(await readFile('tests/accuracy/handovers.ts'))
const engine=await adapter('.')
assert.equal(engine.version,'0.3.0')
type Item={id:string;locale:Locale;pcm:Float32Array;expected:string}
async function collect(locale:Locale){
  const list:Item[]=[]
  for await(const r of scope.clips(locale,8))list.push({...r,pcm:r.pcm.slice()})
  assert.equal(list.length,8)
  return list
}
const da=await collect('da-DK'),en=await collect('en-US')
function material(items:Item[],noise:boolean,quiet:boolean){
  let seed=1057,frames=0
  const rng=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2147483648-1}
  const blocks:Float32Array[]=[]
  const regions=items.map((r,i)=>{
    const start=frames/rate
    const piece=quiet&&i%2===1?r.pcm.map(v=>.04*v):r.pcm
    frames+=piece.length
    const end=frames/rate
    blocks.push(piece)
    if(i+1<items.length){
      const gap=new Float32Array(Math.round(rate*.25))
      blocks.push(gap)
      frames+=gap.length
    }
    return {start,end,locale:r.locale,key:r.id}
  })
  const pcm=combine(blocks)
  assert.equal(pcm.length,frames)
  if(noise)for(let i=0;i<pcm.length;i++)pcm[i]=Math.max(-1,Math.min(1,pcm[i]+.001*rng()))
  return {pcm,regions,reference:items.map(r=>r.expected).join(' ')}
}
type Experiment=Awaited<ReturnType<typeof run>>
const rows:Experiment[]=[]
async function one(id:string,list:Item[],noise:boolean,quiet=false){
  rows.push(await run(id,list,noise,quiet,rows.length%2===1))
}
async function run(id:string,list:Item[],noise:boolean,quiet:boolean,reverse:boolean){
  const {pcm,regions,reference}=material(list,noise,quiet)
  const input=sha(Buffer.from(pcm.buffer,pcm.byteOffset,pcm.byteLength))
  const trials=[]
  for(const followPair of reverse?[true,false]:[false,true]){
    engine.reset()
    const result=await engine.run(pcm,{
      mode:'auto',quality:'balanced',preference:'en-GB',lock:'da-DK',
      bilingual:true,followPair,skipQueue:true
    })
    const {words,duration,decisions,findings,metrics,audit}=result
    const location=decisions.at(-1)?.language??list[0].locale
    const {final}=asDocument(words,duration,location,'auto',findings,decisions)
    const raw=compare(reference,final.original,'da-DK')
    const shown=compare(reference,final.text,'da-DK')
    const summary=regions.map(({start,end,locale})=>{
      const matches=decisions.flatMap((d,i)=>{
        const from=Math.max(start,d.at),to=Math.min(end,decisions[i+1]?.at??duration)
        return from<to&&family(locale)===family(d.language)?[{from,to,seen:d.chosen}]:[]
      })
      return {seconds:end-start,right:matches.reduce((v,r)=>v+r.to-r.from,0),
        secondsUntilChosen:matches.length?Math.max(0,matches[0].seen-start):null}
    })
    const right=summary.reduce((a,r)=>a+r.right,0),den=summary.reduce((a,r)=>a+r.seconds,0)
    const changed=decisions.filter((v,i)=>i>0&&family(v.language)!==family(decisions[i-1].language)).length
    trials.push({followPair,raw:raw.normalized.words,shown:shown.normalized.words,
      rawWer:wer(raw.normalized.words),wer:wer(shown.normalized.words),
      activeLanguagePct:100*right/den,changed,summary,duration,audit,metrics,
      auto:final.evidence?.filter(e=>e.state==='changed').length??0})
  }
  trials.sort((a,b)=>Number(a.followPair)-Number(b.followPair))
  console.log(id,trials.map(t=>[t.wer,t.activeLanguagePct,t.changed,t.metrics.rtf]))
  pcm.fill(0)
  return {id,input,noise,quiet,regions,trials}
}
try{
  const alternate=(a:Item[],b:Item[])=>a.flatMap((v,i)=>[v,b[i]])
  await one('steady-da',da,true)
  await one('steady-en',en,true)
  await one('alternating-clean',alternate(da,en),false)
  await one('alternating-noisy',alternate(da,en),true)
  await one('quiet-danish',alternate(en,da),true,true)
  await one('quiet-english',alternate(da,en),true,true)
}finally{
  engine.close()
  for(const r of [...da,...en])r.pcm.fill(0)
}
const alternating=rows.filter(r=>!r.id.startsWith('steady-'))
const controls=rows.filter(r=>r.id.startsWith('steady-'))
assert.equal(alternating.length,4)
assert.equal(controls.length,2)
const paired=[0,1].map(arm=>{
  const active=alternating.map(r=>r.trials[arm])
  assert(active.every(t=>t.followPair===Boolean(arm)))
  const shown=active.reduce((a,t)=>add(a,t.shown),zero())
  const raw=active.reduce((a,t)=>add(a,t.raw),zero())
  const parts=active.flatMap(t=>t.summary)
  const seconds=parts.reduce((s,t)=>s+t.seconds,0)
  const matched=parts.reduce((s,t)=>s+t.right,0)
  return {shown,raw,seconds,matched,shownWER:wer(shown)!,rawWER:wer(raw)!,
    activeLanguagePct:100*matched/seconds,
    maxRtf:Math.max(...rows.map(r=>r.trials[arm].metrics.rtf))}
})
const [before,after]=paired
const decision={
  fewerErrors:after.shownWER<before.shownWER,
  activeGain:after.activeLanguagePct-before.activeLanguagePct>=5,
  controlSwitches:controls.every(({trials:[a,b]})=>b.changed<=a.changed),
  controlErrors:controls.every(({trials:[a,b]})=>b.wer!<=a.wer!+.5),
  cpu:after.maxRtf<1
}
const suitableForBrowserTest=Object.values(decision).every(Boolean)
console.log({paired,decision,suitableForBrowserTest})
const note='Eight pilot utterances per language. Same speakers may recur. These are repeated conditions, never extra independent recordings. Evaluate on all marked source time including natural endpoint silence, excluding inserted gaps. Timing estimates from accelerated single-thread WASM with the queue check suppressed.'
await writeFile(join(out,scope.stage+'-handover-'+tag+'.json'),JSON.stringify({
  source,method,stage:scope.stage,manifest:scope.pin,rows,note,paired,decision,suitableForBrowserTest},null,2)+'\n',{flag:'wx'})
