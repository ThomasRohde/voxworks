// Development-only calibration. Use language posterior values available
// in the existing fast prediction, before sister-class restriction.
// No hearing history, recordings, text or per-clip features in the output.
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {packageBytes} from '../../shared/packages.ts'
import {files,inflate} from '../../shared/languages.ts'
import {Recognizer,single,type Detected} from '../../shared/asr.ts'
import {shortlist,type Shortlist} from '../../shared/quality/posterior.ts'
import {LanguageGate} from '../../shared/recognition.ts'
import {SpeechGain,signalFloor} from '../../src/speech/level.ts'
import {waveSource,combine,rate} from '../../shared/audio.ts'
import {pilot} from './pilot.ts'
import {family,sha} from './paired.ts'
assert.equal(process.argv.length,2)
const scope=await pilot('development')
const folder='artifacts/paired/pilots'
await mkdir(folder,{recursive:true})
const raw=await readFile('.scratch/paired/north/manifest.json')
const extra=JSON.parse(raw.toString())
assert.equal(extra.manifest,scope.pin)
assert.equal(extra.group,'development')
assert.equal(extra.split,'dev')
const locked=JSON.parse(await readFile('.scratch/paired/manifest.json','utf8'))
const seen=new Set<string>()
for(const g of locked.groups)for(const r of g.records){
  assert.match(r.id,/^[0-9]+$/)
  if(g.group!=='development')seen.add(r.id)
  seen.add(r.pcm)
  seen.add(r.input)
}
const runtime=single(Uint8Array.from(await packageBytes(files['tinyasr.wasm'])).buffer)
const vad=await inflate(Uint8Array.from(await packageBytes(files['silero_vad.onnx.gz'])).buffer)
const lid=await inflate(Uint8Array.from(await packageBytes(files['tinylid.bin.gz'])).buffer)
const {x,memory}=runtime
let top:Shortlist|null|undefined
let total=0,calls=0
let scores:number[]=[]
let inventory:string[]=[]
const underlying={...x,tinylid_predict_parallel(h:number,speech:number,n:number,r:number,pad:number,output:number){
  const done=x.tinylid_predict_parallel(h,speech,n,r,pad,output)
  const size=x.tinylid_num_languages(h)
  assert(size>6&&size<2048&&!done)
  if(!inventory.length){
    const labels=new TextDecoder()
    for(let i=0;i<size;i++){
      const label=x.tinylid_language(h,i)
      const bytes=new Uint8Array(memory.buffer,label,Math.min(96,memory.buffer.byteLength-label))
      assert(bytes.indexOf(0)>0)
      inventory.push(labels.decode(bytes.slice(0,bytes.indexOf(0))))
    }
  }
  assert.equal(size,inventory.length)
  scores=Array.from(new Float32Array(memory.buffer,output,size))
  assert(scores.every(p=>Number.isFinite(p)&&p>=0&&p<=1))
  assert(Math.abs(scores.reduce((a,b)=>a+b,0)-1)<1e-4)
  return done
}}
runtime.x={...x,tinylid_detect(h,input,n,candidates,out,len,p){
  const t=performance.now()
  top=shortlist(underlying,memory,h,input,n,candidates)
  calls++
  total+=performance.now()-t
  assert.notEqual(top,undefined)
  if(!top)return 0
  const label=new TextEncoder().encode(top.first+'\0')
  assert(label.length<=len)
  new Uint8Array(memory.buffer,out,label.length).set(label)
  new Float32Array(memory.buffer,p,1)[0]=top.probability
  return 1
}}
const engine=new Recognizer(runtime)
function sample(pcm:Float32Array){
  const gain=new SpeechGain()
  const gate=new LanguageGate()
  const frames=new Float32Array(Math.min(pcm.length,rate*10))
  let cursor=0,last=-Infinity,next=2.4*rate
  try{
    while(cursor<frames.length){
      const raw=pcm.subarray(cursor,Math.min(frames.length,cursor+640))
      const peak=raw.reduce((a,b)=>Math.max(a,Math.abs(b)),0)
      frames.set(gain.process(raw,peak),cursor)
      cursor+=raw.length
      if(peak>signalFloor)last=cursor
      const end=cursor===pcm.length
      if(!(cursor>=next&&cursor-last<=rate*4)&&!end)continue
      next=cursor+rate*1.6
      const audio=frames.subarray(0,cursor)
      const vote:Detected|null=engine.detect(audio,lid,vad,'en-US')
      if(!gate.accept(vote)&&!end)continue
      if(!vote||!top)continue
      const p=top
      assert.equal(p.first,family(vote.language))
      return {at:cursor/rate,p,logits:scores.map(x=>Math.log(Math.max(x,1e-9)))}
    }
    throw Error('unrecognized opening')
  }finally{frames.fill(0)}
}
const rows=[]
try{
  for(const locale of ['sv-SE','nb-NO'] as const){
    const t=performance.now()
    for await(const {id,pcm} of scope.clips(locale)){
      const r=locked.groups.find((g:{group:string;locale:string})=>g.group==='development'&&g.locale===locale)
        .records.find((r:{pcm:string})=>r.pcm===id)
      rows.push({locale,id,group:'development',prompt:r.id,...sample(pcm)})
    }
    const add=extra.groups.find((g:{locale:string})=>g.locale===locale)
    for(const entry of add.records){
      assert(!seen.has(entry.input)&&!seen.has(entry.prompt))
      assert.match(entry.source,/^\d+\.wav$/)
      const bytes=await readFile(join('.scratch/paired/north',locale,entry.source))
      assert.equal(sha(bytes),entry.input)
      const source=await waveSource(new Blob([Uint8Array.from(bytes)]))
      assert(source)
      const chunks=[]
      for await(const part of source.chunks())chunks.push(part)
      const pcm=combine(chunks)
      const id=sha(Buffer.from(pcm.buffer,pcm.byteOffset,pcm.byteLength))
      assert(!seen.has(id))
      seen.add(id);seen.add(entry.input)
      try{rows.push({locale,id,group:'extra',prompt:entry.prompt,...sample(pcm)})}finally{pcm.fill(0)}
    }
    console.log(locale,rows.filter(r=>r.locale===locale).length,'elapsed',Math.round(performance.now()-t),'ms')
  }
}finally{engine.dispose()}
assert.equal(new Set(rows.map(r=>r.id)).size,rows.length)

type Example=typeof rows[number]
const groups={
  pair:['sv','no'],
  local:['sv','no','da','fi','is','nl','de','en'],
  all:inventory.filter(code=>code!=='other'&&code!=='nospeech')
}
type SetName=keyof typeof groups
function fit(subset:Example[],which:SetName){
  const codes=groups[which].filter(c=>inventory.includes(c))
  // Subtracting the mean log score removes the normalizer. Shrink
  // coefficients together with a ridge penalty to limit overfitting.
  const indexes=codes.map(c=>inventory.indexOf(c))
  assert.equal(new Set(indexes).size,indexes.length)
  const mean=(values:number[])=>values.reduce((a,b)=>a+b,0)/values.length
  const transform=(r:Example)=>{
    const x=indexes.map(i=>r.logits[i])
    const level=mean(x)
    return x.map(q=>q-level)
  }
  const feats=subset.map(transform)
  const labels=subset.map(r=>Number(r.locale==='sv-SE'))
  const mu=codes.map((_,i)=>mean(feats.map(x=>x[i])))
  const scale=codes.map((_,i)=>Math.sqrt(.25+mean(feats.map(x=>(x[i]-mu[i])**2))))
  const norm=feats.map(x=>x.map((v,i)=>(v-mu[i])/scale[i]))
  const beta=mu.map(()=>0)
  const pos=labels.filter(Boolean).length
  assert(pos>=12&&labels.length-pos>=12)
  const dot=(a:number[],b:number[])=>a.reduce((s,v,i)=>s+v*b[i],0)
  const step=1/(.25*norm[0].length+.1)
  let bias=0
  for(let n=0;n<250;n++){
    const grad=beta.map(x=>.1*x)
    let total=0
    for(const [i,x] of norm.entries()){
      const y=labels[i]
      const residual=1/(1+Math.exp(-(bias+dot(x,beta))))-y
      const weight=.5/(y?pos:labels.length-pos)
      total+=weight*residual
      for(let j=0;j<x.length;j++)grad[j]+=weight*residual*x[j]
    }
    for(let i=0;i<beta.length;i++)beta[i]-=step*grad[i]
    bias-=step*total
  }
  const coefficients=beta.map((v,i)=>v/scale[i])
  const m=mean(coefficients)
  const weights=coefficients.map(v=>v-m)
  const intercept=bias-dot(coefficients,mu)
  const score=(r:Example)=>intercept+dot(weights,indexes.map(i=>r.logits[i]))
  return {codes,weights,intercept,score}
}
const familySets=Object.keys(groups) as SetName[]
const diagnostics=[]
const models=[]
for(const set of familySets){
  const model=fit(rows,set)
  models.push({set,codes:model.codes,weights:model.weights,intercept:model.intercept})
  // Entire translated prompts stay together. If a translation occurs
  // in both acquisition batches it travels with the first. Keeping
  // both directions in the split leaves 29 and 23 per language.
  const early=new Set(rows.filter(r=>r.group==='development').map(r=>r.prompt))
  for(const key of ['prompt-folds','other-batch'] as const){
    const group=(r:Example)=>key==='other-batch'?Number(early.has(r.prompt)):Number(r.prompt)%5
    const blocked=new Set(rows.map(group))
    const predictions=[]
    for(const groupID of blocked){
      const test: Example[]=rows.filter(r=>group(r)===groupID)
      const held=new Set(test.map(r=>r.prompt))
      const train=rows.filter(r=>!held.has(r.prompt))
      const {score}=fit(train,set)
      for(const row of test)predictions.push({row,score:score(row)})
    }
    assert.equal(predictions.length,rows.length)
    for(const margin of [0,.5,1,1.5]){
      let corrected=0,harm=0,fixedEarly=0,fixedExtra=0
      for(const {row,score} of predictions){
        const {p}=row
        if(p.first!=='no'||p.second!=='sv'||p.probability>=.88||
          p.alternative<.04||p.voiced<1||score<margin)continue
        if(row.locale==='sv-SE'){
          corrected++
          if(row.group==='development')fixedEarly++
          else fixedExtra++
        }else harm++
      }
      diagnostics.push({set,key,margin,corrected,harm,fixedEarly,fixedExtra})
    }
  }
}
const info={manifest:scope.pin,extra:sha(raw),script:sha(await readFile('tests/accuracy/fit-language.ts')),
 binding:sha(await readFile('shared/quality/posterior.ts')),calls,total,models,diagnostics,
 n:rows.length,prompts:new Set(rows.map(r=>r.prompt)).size}
await writeFile(join(folder,'development-fit.json'),JSON.stringify(info,null,2)+'\n',{flag:'wx'})
console.table(diagnostics)
